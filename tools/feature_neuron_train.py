"""Train the Neuron tab's 8x8 digit classifier and write its weights and held-out test set.

    python3 -B tools/feature_neuron_train.py [--check]

There is no dataset: ten hand-drawn 5x7 glyphs are placed on an 8x8 grid and distorted
(shift, stroke dropout, stray pixels, intensity jitter, sensor noise) into a synthetic
training set and a separate test set. A softmax classifier (one weight vector and bias per
class) is fitted with plain gradient descent in numpy. The channel is not part of training:
the weights know nothing about speakers or phase.

Writes src/tabs/neuron/weights.json and src/tabs/neuron/testset.json. Pixels are stored as
one hex digit each (0..f, i.e. sixteenths of full brightness), row by row. With --check
nothing is written; the script fails if the committed files differ from a fresh run.
"""
import argparse
import json
from pathlib import Path
import sys

import numpy as np

SIZE = 8
LEVELS = 15  # pixel intensities are quantised to 0..15
SEED = 2026
TRAIN_PER_CLASS = 600
TEST_PER_CLASS = 30
EPOCHS = 2000
LEARNING_RATE = 1.0
WEIGHT_DECAY = 2e-3

# Distortions, applied in this order to every synthetic sample.
SHIFTS_X = (0, 1)           # the 5x7 glyph sits at column 1 + shift, row 0 + shift
SHIFTS_Y = (0, 1)
STROKE_DROPOUT = 0.07      # chance that a lit pixel is missing
STRAY_PIXELS = 0.035       # chance that a dark pixel is lit
INTENSITY = (0.55, 1.0)    # brightness of a lit pixel
SENSOR_NOISE = 0.10        # standard deviation of additive noise, before clipping

GLYPHS = {
    0: (".###.", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."),
    1: ("..#..", ".##..", "..#..", "..#..", "..#..", "..#..", ".###."),
    2: (".###.", "#...#", "....#", "...#.", "..#..", ".#...", "#####"),
    3: (".###.", "#...#", "....#", "..##.", "....#", "#...#", ".###."),
    4: ("...#.", "..##.", ".#.#.", "#..#.", "#####", "...#.", "...#."),
    5: ("#####", "#....", "####.", "....#", "....#", "#...#", ".###."),
    6: (".###.", "#....", "#....", "####.", "#...#", "#...#", ".###."),
    7: ("#####", "....#", "...#.", "..#..", "..#..", "..#..", "..#.."),
    8: (".###.", "#...#", "#...#", ".###.", "#...#", "#...#", ".###."),
    9: (".###.", "#...#", "#...#", ".####", "....#", "....#", ".###."),
}


def glyph_image(digit, dx=0, dy=0):
    """The glyph as an 8x8 array of 0/1, its top-left corner at column 1 + dx, row dy."""
    image = np.zeros((SIZE, SIZE))
    for row, line in enumerate(GLYPHS[digit]):
        for column, mark in enumerate(line):
            if mark == "#":
                image[row + dy, column + 1 + dx] = 1
    return image


def distort(digit, rng):
    image = glyph_image(digit, rng.choice(SHIFTS_X), rng.choice(SHIFTS_Y))
    lit = image > 0
    image[lit & (rng.random(image.shape) < STROKE_DROPOUT)] = 0
    image[~lit & (rng.random(image.shape) < STRAY_PIXELS)] = 1
    image *= rng.uniform(*INTENSITY, size=image.shape)
    image += rng.normal(0, SENSOR_NOISE, size=image.shape)
    return np.round(np.clip(image, 0, 1) * LEVELS).astype(int).ravel()


def dataset(per_class, rng):
    labels = np.repeat(np.arange(10), per_class)
    pixels = np.array([distort(digit, rng) for digit in labels])
    order = rng.permutation(len(labels))
    return pixels[order], labels[order]


def train(pixels, labels):
    """Full-batch softmax regression with weight decay, from zero weights."""
    x = pixels / LEVELS
    target = np.eye(10)[labels]
    weights = np.zeros((10, SIZE * SIZE))
    bias = np.zeros(10)
    for _ in range(EPOCHS):
        scores = x @ weights.T + bias
        scores -= scores.max(axis=1, keepdims=True)
        probability = np.exp(scores)
        probability /= probability.sum(axis=1, keepdims=True)
        error = (probability - target) / len(x)
        weights -= LEARNING_RATE * (error.T @ x + WEIGHT_DECAY * weights)
        bias -= LEARNING_RATE * error.sum(axis=0)
    return weights, bias


def accuracy(weights, bias, pixels, labels):
    return float(np.mean(np.argmax(pixels / LEVELS @ weights.T + bias, axis=1) == labels))


def hex_rows(pixels):
    return ["".join(format(value, "x") for value in image) for image in pixels]


def build():
    rng = np.random.default_rng(SEED)
    train_pixels, train_labels = dataset(TRAIN_PER_CLASS, rng)
    test_pixels, test_labels = dataset(TEST_PER_CLASS, rng)
    weights, bias = train(train_pixels, train_labels)
    # The app computes with exactly these rounded numbers, so score them, not the raw fit.
    weights, bias = np.round(weights, 4), np.round(bias, 4)
    glyphs = [(glyph_image(digit) * LEVELS).astype(int).ravel() for digit in range(10)]
    model = {
        "size": SIZE,
        "levels": LEVELS,
        "weights": weights.tolist(),
        "bias": bias.tolist(),
        "glyphs": hex_rows(glyphs),
        "training": {
            "seed": SEED, "samples": len(train_labels), "epochs": EPOCHS,
            "accuracy": round(accuracy(weights, bias, train_pixels, train_labels), 4),
            "testAccuracy": round(accuracy(weights, bias, test_pixels, test_labels), 4),
        },
    }
    testset = {"levels": LEVELS, "labels": test_labels.tolist(), "images": hex_rows(test_pixels)}
    return model, testset


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--check", action="store_true", help="Compare with the committed files instead of writing")
    args = parser.parse_args()
    folder = Path(__file__).resolve().parent.parent / "src" / "tabs" / "neuron"
    model, testset = build()
    print(json.dumps(model["training"]))
    stale = []
    for name, data in (("weights.json", model), ("testset.json", testset)):
        text = json.dumps(data, separators=(",", ":")) + "\n"
        path = folder / name
        if args.check:
            if not path.exists() or path.read_text() != text:
                stale.append(name)
        else:
            path.write_text(text)
            print(f"wrote {path}")
    if stale:
        sys.exit(f"out of date: {', '.join(stale)}; re-run without --check")


if __name__ == "__main__":
    main()
