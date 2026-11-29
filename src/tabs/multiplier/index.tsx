import { ReactFlowProvider } from '@xyflow/react';
import App from '../../App';
import type { TabProps } from '../registry';

export default function MultiplierTab({ active }: TabProps) {
  return <ReactFlowProvider><App active={active}/></ReactFlowProvider>;
}
