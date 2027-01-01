'use strict';
// Audit-only preload: accelerator initializes normally (info works), but any render() fails.
const Module = require('node:module');
const orig = Module._load;
Module._load = function(request, parent, isMain) {
  const result = orig.apply(this, arguments);
  if (parent && /src[\\/]lib[\\/]doc-service\.js$/.test(parent.filename || '') && request.includes('fitz-accel')) {
    return Object.assign({}, result, {
      getFitzAccelerator: async () => {
        const client = await result.getFitzAccelerator();
        if (client) {
          client.render = async () => { throw new Error('AUDIT_FAULT_INJECTED_FITZ_RENDER'); };
        }
        return client;
      }
    });
  }
  return result;
};