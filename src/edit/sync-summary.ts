/** One-line summary of a ParentSquare calendar check, for toasts and alerts. */
export const syncSummary = (r: { added: number; linked: number; updated: number; removed: number }) => {
  const bits = [r.added && `${r.added} new`, r.updated && `${r.updated} updated`, r.linked && `${r.linked} matched to events already on the site`, r.removed && `${r.removed} removed`].filter(Boolean);
  return bits.length ? `ParentSquare checked: ${bits.join(', ')}.` : 'ParentSquare checked: nothing new.';
};
