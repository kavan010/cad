import type { IncomingMessage, ServerResponse } from 'node:http';
import { envFromProcess, projectsHandler } from '../../server/projects.js';

// Vercel function: GET /api/projects (gallery of everyone's projects)
export default function handler(req: IncomingMessage, res: ServerResponse) {
  return projectsHandler(req, res, envFromProcess());
}
