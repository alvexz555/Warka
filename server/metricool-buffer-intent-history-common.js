export const invalid = () => { throw new Error("Invalid intent history"); };
export const validTimestamp = value => typeof value === "string" && Number.isFinite(Date.parse(value)) &&
  new Date(Date.parse(value)).toISOString() === value;
export const validReference = value => typeof value === "string" && value.trim().length >= 1 && value.trim().length <= 500;
export const validLocalId = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(value);
export const exactEvent = (event, keys) => event && typeof event === "object" && !Array.isArray(event) &&
  Object.keys(event).length === keys.length && keys.every(key => Object.hasOwn(event, key)) && validTimestamp(event.at);
export const eventIs = (event, type, keys) => exactEvent(event, ["at", "type", ...keys]) && event.type === type;
export const reference = value => validReference(value) && value === value.trim();
