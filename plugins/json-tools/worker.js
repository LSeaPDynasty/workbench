importScripts('compare.js');
self.onmessage = event => {
  const {id, left, right} = event.data;
  try { self.postMessage({id, result: JSONToolsCore.compareJSON(left, right)}); }
  catch (error) { self.postMessage({id, error: error.message || '对比失败'}); }
};
