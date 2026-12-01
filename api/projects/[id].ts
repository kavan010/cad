import type { IncomingMessage, ServerResponse } from 'node:http';
import { envFromProcess, projectsHandler } from '../../server/projects.js';

// Vercel function: GET | PUT | DELETE /api/projects/:id
export default function handler(req: IncomingMessage, res: ServerResponse) {
  return projectsHandler(req, res, envFromProcess());
}
