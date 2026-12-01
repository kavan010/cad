import type { IncomingMessage, ServerResponse } from 'node:http';
import { componentEnvFromProcess, componentsHandler } from '../../server/components.js';

// Vercel function: PATCH/DELETE /api/components/:id (review)
export default function handler(req: IncomingMessage, res: ServerResponse) {
  return componentsHandler(req, res, componentEnvFromProcess());
}
