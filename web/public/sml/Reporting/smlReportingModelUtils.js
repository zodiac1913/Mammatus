"use strict";

export function parseModelConfig(cfg) {
  if (typeof cfg === "string") {
    return JSON.parse(cfg);
  }
  return cfg || null;
}

export function firstDefined(...values) {
  return values.find((value) => value !== undefined && value !== null);
}

export function toModelList(items, ModelType) {
  if (!Array.isArray(items)) {
    return [];
  }
  return items.map((item) => new ModelType(item));
}

export function parseListValue(value) {
  if (typeof value === "string") {
    return JSON.parse(value) || [];
  }
  return Array.isArray(value) ? value : [];
}