'use strict';
// Audit-only preload: emulate a missing/unusable fitz accelerator by returning null.
const Module = require('node:module');
const orig = Module._load;
Module._load = function(request, parent, isMain) {
  const result = orig.apply(this, arguments);
  if (parent && /src[\\/]lib[\\/]doc-service\.js$/.test(parent.filename || '') && request.includes('fitz-accel')) {
    return Object.assign({}, result, { getFitzAccelerator: async () => null });
  }
  return result;
};