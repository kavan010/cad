import type { IncomingMessage, ServerResponse } from 'node:http';
import { componentEnvFromProcess, componentsHandler } from '../../server/components.js';

// Vercel function: GET/POST /api/components (community component library)
export default function handler(req: IncomingMessage, res: ServerResponse) {
  return componentsHandler(req, res, componentEnvFromProcess());
}
