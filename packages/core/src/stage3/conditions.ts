import { walkItems, type Checklist, type ConditionalAction } from "../reonic/checklist.js";

/** Items some condition depends on. They must be answered before visibility can be computed. */
export function gatekeeperIds(checklist: Checklist): Set<string> {
  const out = new Set<string>();
  const add = (a?: ConditionalAction) => a && out.add(a.condition.itemId);
  for (const block of checklist.blocks) {
    add(block.conditionalAction);
    for (const segment of block.segments) {
      add(segment.conditionalAction);
      for (const item of segment.items) add(item.conditionalAction);
    }
  }
  return out;
}

/**
 * Items that are visible given the filled parts (checked options, image slots with uploads).
 * References only point backwards, so a single pass in display order is enough. Per checklist.types.ts
 * the parts of a hidden item count as not filled, even if an answer was extracted for them.
 */
export function visibleItems(checklist: Checklist, filledParts: ReadonlySet<string>): Set<string> {
  const visible = new Set<string>();
  const shown = (a?: ConditionalAction) => {
    if (!a) return true;
    const isFilled = visible.has(a.condition.itemId) && filledParts.has(a.condition.partId);
    const holds = isFilled === a.condition.filled;
    return a.action === "show" ? holds : !holds;
  };
  for (const { block, segment, item } of walkItems(checklist)) {
    if (shown(block.conditionalAction) && shown(segment.conditionalAction) && shown(item.conditionalAction)) visible.add(item.id);
  }
  return visible;
}
