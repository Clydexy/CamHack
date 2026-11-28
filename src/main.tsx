import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReactFlowProvider } from '@xyflow/react';
import App from './App';

createRoot(document.getElementById('root')!).render(<React.StrictMode><ReactFlowProvider><App/></ReactFlowProvider></React.StrictMode>);
