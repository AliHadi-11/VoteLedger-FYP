'use strict';

// Bound the recursive walkers before they run. Parent/prev links are not children.
// This local mitigation covers GHSA-vfj7-8cjw-p6xm; upstream 3.0.3 has no patch.
module.exports = ast => {
  const queue = [[ast, 0]];
  const seen = new WeakSet();
  while (queue.length) {
    const [node, depth] = queue.pop();
    if (!node || typeof node !== 'object') continue;
    if (depth > 64 || seen.has(node)) {
      throw new RangeError('Brace AST exceeds the safe nesting depth or contains a cycle');
    }
    seen.add(node);
    if (Array.isArray(node.nodes)) {
      for (const child of node.nodes) queue.push([child, depth + 1]);
    }
  }
};
