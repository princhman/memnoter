// A card the scheduler marked as repeatedly forgotten, or imported as one.
export function isLeech(card: { metadata?: { tags: string[] } }) {
  return !!card.metadata?.tags.some(tag => tag.toLowerCase() === 'leech');
}
