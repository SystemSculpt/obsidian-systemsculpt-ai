
const deeplyFrozen = new WeakSet<object>();

function isObject(value: unknown): value is object {
  return value !== null && typeof value === "object";
}

export function isDeeplyFrozen(value: unknown): boolean {
  if (!isObject(value)) return true;
  if (deeplyFrozen.has(value)) return true;
  const visited = new Set<object>();
  const pending: object[] = [value];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (visited.has(current) || deeplyFrozen.has(current)) continue;
    if (!Object.isFrozen(current)) return false;
    visited.add(current);
    for (const child of Object.values(current)) {
      if (isObject(child)) pending.push(child);
    }
  }
  for (const current of visited) deeplyFrozen.add(current);
  return true;
}

export function deepFreeze<T>(value: T): T {
  if (!isObject(value) || deeplyFrozen.has(value)) return value;
  const visited = new Set<object>();
  const pending: object[] = [value];
  while (pending.length > 0) {
    const current = pending.pop()!;
    if (visited.has(current) || deeplyFrozen.has(current)) continue;
    visited.add(current);
    for (const child of Object.values(current)) {
      if (isObject(child)) pending.push(child);
    }
    Object.freeze(current);
  }
  for (const current of visited) deeplyFrozen.add(current);
  return value;
}

export function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!isObject(left) || !isObject(right)) {
    return typeof left === "number" && typeof right === "number"
      && Number.isNaN(left) && Number.isNaN(right);
  }
  const leftArray = Array.isArray(left);
  if (leftArray !== Array.isArray(right)) return false;
  if (leftArray) {
    const leftItems = left as readonly unknown[];
    const rightItems = right as readonly unknown[];
    if (leftItems.length !== rightItems.length) return false;
    for (let index = 0; index < leftItems.length; index += 1) {
      if (!sameJsonValue(leftItems[index], rightItems[index])) return false;
    }
    return true;
  }
  const leftRecord = left as Readonly<Record<string, unknown>>;
  const rightRecord = right as Readonly<Record<string, unknown>>;
  let leftCount = 0;
  for (const key of Object.keys(leftRecord)) {
    const value = leftRecord[key];
    if (value === undefined) continue;
    leftCount += 1;
    if (!Object.prototype.hasOwnProperty.call(rightRecord, key)) return false;
    if (!sameJsonValue(value, rightRecord[key])) return false;
  }
  let rightCount = 0;
  for (const key of Object.keys(rightRecord)) {
    if (rightRecord[key] !== undefined) rightCount += 1;
  }
  return leftCount === rightCount;
}

export function contentKeys(values: readonly unknown[]): readonly unknown[] {
  return Object.freeze(values.map((value) =>
    isDeeplyFrozen(value) ? value : JSON.stringify(value) ?? "undefined"));
}

export function sameContentKeys(
  left: readonly unknown[],
  right: readonly unknown[],
): boolean {
  return left === right || (left.length === right.length && left.every((entry, index) => {
    const other = right[index];
    return entry === other || (
      typeof entry !== "string"
      && typeof other !== "string"
      && sameJsonValue(entry, other)
    );
  }));
}
