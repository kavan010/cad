// Shared types for agent tool executors.

export interface ToolImage {
  media_type: 'image/jpeg' | 'image/png';
  /** Base64 without the data: prefix. */
  data: string;
}

export interface ToolOutput {
  /** Structured result returned to the model (serialised as JSON text). */
  result: unknown;
  /** One line for the activity list ("Extruded Sketch1 by 3 mm → Body1"). */
  summary: string;
  images?: ToolImage[];
}

export interface Attachment {
  id: string;
  name: string;
  kind: 'image' | 'pdf' | 'cad';
  mediaType: string;
  size: number;
  /** Base64 data (images / PDFs are also sent to the model). */
  data: string;
}

export interface ToolContext {
  signal: AbortSignal;
  /** Files the user attached in this conversation. */
  attachments: Map<string, Attachment>;
  /** Plan checklist updates (rendered in the chat). */
  setPlan: (steps: { text: string; status: string }[]) => void;
}

export type ToolFn = (input: Record<string, unknown>, ctx: ToolContext) => Promise<ToolOutput>;
