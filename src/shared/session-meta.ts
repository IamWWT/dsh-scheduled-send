export interface SessionMetaRow {
  title?: string;
  cwd?: string;
}

export interface SessionListLike {
  byId?: Record<string, {
    displayTitle?: string;
    title?: string;
    cwd?: string;
  }>;
}

export function sessionMetaOf(snap: SessionListLike | undefined): Record<string, SessionMetaRow> {
  const out: Record<string, SessionMetaRow> = {};
  const byId = snap?.byId;
  if (!byId) return out;
  for (const [id, row] of Object.entries(byId)) {
    out[id] = {
      title: row?.displayTitle ?? row?.title ?? undefined,
      cwd: row?.cwd ?? undefined,
    };
  }
  return out;
}