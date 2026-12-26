import { create } from './dom.js';

/**
 * What a node may do, as { label, level, detail }. The level is "allowed",
 * "blocked", or "unlimited" for a command without a sandbox.
 */
export function permissionsOf(node) {
  if (node.kind === 'human-gate') {
    const blocked = (label) => ({ label, level: 'blocked', detail: 'none' });
    const command = { label: 'Run commands', level: 'unlimited', detail: 'without a sandbox, after you approve' };
    return [
      blocked('Read files'),
      blocked('Change files'),
      node.command === null ? blocked('Run commands') : command,
      node.command === null ? blocked('Use the network') : { ...command, label: 'Use the network', detail: 'through its command' },
    ];
  }
  const { fsRead, fsWrite, allowExec, allowNetwork } = node.capabilities;
  const row = (label, allowed, detail) => ({ label, level: allowed ? 'allowed' : 'blocked', detail });
  return [
    row('Read files', fsRead.length > 0, fsRead.join(', ') || 'none'),
    row('Change files', fsWrite.length > 0, fsWrite.join(', ') || 'none'),
    row('Run commands', allowExec, allowExec ? 'in a sandbox' : 'not allowed'),
    row('Use the network', allowExec && allowNetwork, allowNetwork ? (allowExec ? 'through its commands' : 'needs commands') : 'blocked'),
  ];
}

/** One row for each node, one column for each permission. */
export function createPermissionMatrix({ nodes }) {
  const rows = nodes.map((node) => [node.name, permissionsOf(node)]);
  const head = ['', ...rows[0][1].map(({ label }) => label)].map((label) => create('th', '', label));
  const body = rows.map(([name, permissions]) => {
    const cells = permissions.map(({ level, detail }) => create('td', level, detail));
    return create('tr', '', [create('th', '', name), ...cells]);
  });
  return create('table', 'matrix', [create('thead', '', [create('tr', '', head)]), create('tbody', '', body)]);
}
