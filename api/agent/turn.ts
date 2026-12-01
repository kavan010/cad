import type { IncomingMessage, ServerResponse } from 'node:http';
import { agentEnvFromProcess, agentHandler } from '../../server/agent.js';

// Vercel function: /api/agent/turn (CAD agent; provider keys stay server-side)
export const config = { maxDuration: 300 };
export default function handler(req: IncomingMessage, res: ServerResponse) {
  return agentHandler(req, res, agentEnvFromProcess());
}
