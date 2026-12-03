import {buildGroupTree} from '../baota/helpers';

export const NEW_GROUP = 'new';
export class GroupSelectionError extends Error {}
const endpoints = {host: '/api/host/group/', panel: '/api/baota/group/'};
const kinds = ['host', 'panel'];

export function serverGroupPath(nodes, id, parent = []) {
  if (!id) return undefined;
  for (const node of nodes) {
    const path = [...parent, node.title ?? node.name];
    if ((node.value ?? node.key) === id) return path;
    const child = serverGroupPath(node.children || [], id, path);
    if (child) return child;
  }
}

function indexTree(nodes, access, entries = new Map(), parent = []) {
  for (const node of nodes) {
    const path = [...parent, node.title ?? node.name];
    const key = JSON.stringify(path);
    const branches = entries.get(key) || [];
    branches.push({id: node.value ?? node.key, manageable: access.is_supper || node.can_manage});
    entries.set(key, branches);
    indexTree(node.children || [], access, entries, path);
  }
  return entries;
}

export function canCreateGroup(access, kind) {
  return access.has(kind === 'host' ? 'host.group.add' : 'baota.group.manage');
}

function match(entries, path) {
  const nodes = entries.get(JSON.stringify(path)) || [];
  return {id: nodes.length === 1 && nodes[0].manageable ? nodes[0].id : null, blocked: nodes.length > 0 &&
    (nodes.length !== 1 || !nodes[0].manageable)};
}

function canUsePath(entries, access, kind, path) {
  const target = match(entries, path);
  if (target.id) return true;
  if (target.blocked || !canCreateGroup(access, kind)) return false;
  for (let depth = path.length - 1; depth > 0; depth--) {
    const parent = match(entries, path.slice(0, depth));
    if (parent.id || parent.blocked) return !!parent.id;
  }
  return true;
}

export function serverGroupOptions(trees, selected, access) {
  const groups = Object.fromEntries(kinds.map(kind => [kind, indexTree(trees[kind], access)]));
  const paths = new Set(kinds.flatMap(kind => [...groups[kind].keys()]));
  const chosenKinds = kinds.filter(kind => selected[kind]);
  const options = [];
  for (const value of paths) {
    const path = JSON.parse(value);
    const ids = Object.fromEntries(kinds.map(kind => [kind, match(groups[kind], path).id]));
    const single = chosenKinds.length === 1 && chosenKinds[0];
    const alternatives = single ? groups[single].get(value) || [] : [];
    if (alternatives.length > 1) {
      for (const group of alternatives.filter(entry => entry.manageable)) {
        options.push({label: path.join(' / ') + '（#' + group.id + '）', value: single + ':' + group.id,
          ids: {[single]: group.id}, path});
      }
      continue;
    }
    if (!ids.host && !ids.panel) continue;
    if (chosenKinds.some(kind => !canUsePath(groups[kind], access, kind, path))) continue;
    options.push({label: path.join(' / '), value, ids, path});
  }
  return options;
}

export async function resolveServerGroup(http, kind, path, access, writeOptions, onWrite) {
  const endpoint = endpoints[kind];
  const load = async () => {
    const groups = await http.get(endpoint);
    return indexTree(kind === 'host' ? groups.treeData : buildGroupTree(groups), access);
  };
  let groups = await load();
  if (!canUsePath(groups, access, kind, path)) throw new GroupSelectionError('分组已变更或无权使用，请刷新后重新选择。');
  const target = match(groups, path);
  if (target.id) return target.id;
  let parent = null;
  for (let index = 0; index < path.length; index++) {
    const current = path.slice(0, index + 1);
    let group = match(groups, current);
    if (group.blocked) throw new GroupSelectionError('找到多个同路径分组或分组无权管理，请在分组管理中核对。');
    if (!group.id) {
      if (!onWrite()) throw new Error('Group form was closed');
      try {
        await http.post(endpoint, {name: path[index], parent_id: parent}, writeOptions);
      } catch (error) {
        // A lost response may have already created the group. Re-read before deciding.
        groups = await load();
        group = match(groups, current);
        if (!group.id) throw error;
      }
      if (!group.id) {
        groups = await load();
        group = match(groups, current);
      }
      if (!group.id) throw new Error('The saved group could not be verified');
    }
    parent = group.id;
  }
  return parent;
}
