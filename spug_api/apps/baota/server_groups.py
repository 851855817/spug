"""Edit the host and panel branches of a server group in one transaction."""
from django.db import IntegrityError
from django.views import View

from apps.account import access
from apps.account.models import ResourceGroupOwner, Role
from libs import auth, json_response
from .resource_monitor.models import ResourceMonitorPreference
from .validation import parse_body, positive_id, text


KINDS = ('host', 'panel')
HOST_ACTIONS = {'create': 'add', 'rename': 'edit', 'move': 'move', 'delete': 'del'}
VIEW = {'host': 'host.host.view', 'panel': 'baota.panel.view'}
ROOT = {'host': 0, 'panel': None}


def require_action(user, kind, action):
    code = 'host.group.' + HOST_ACTIONS[action] if kind == 'host' else 'baota.group.manage'
    access.require(user, VIEW[kind], code)


def group_path(groups, group):
    names, visited = [], set()
    while group:
        if group.pk in visited:
            raise ValueError('分组层级异常，请刷新后重试')
        visited.add(group.pk)
        names.append(group.name)
        group = groups.get(group.parent_id)
    return list(reversed(names))


def descendants(groups, group_id):
    ids = {group_id}
    pending = [group_id]
    for current in pending:
        children = [group.pk for group in groups.values() if group.parent_id == current and group.pk not in ids]
        ids.update(children)
        pending.extend(children)
    return ids


def check_name(model, parent_id, name, group_id=None):
    if model.objects.filter(parent_id=parent_id, name__iexact=name).exclude(pk=group_id).exists():
        raise ValueError('同一层级已有同名分组')


def create_group(user, groups, kind, name, parent_id):
    model = access.group_model(kind)
    check_name(model, parent_id, name)
    group = model.objects.create(name=name, parent_id=parent_id)
    if kind == 'host':
        group.sort_id = group.pk
        group.save(update_fields=['sort_id'])
    access.own_group(user, kind, group.pk)
    groups[group.pk] = group
    return group


def resolve_parent(user, groups, kind, path):
    """Reuse an existing parent or create its missing host/panel counterpart."""
    parent_id = ROOT[kind]
    missing = []
    for index, name in enumerate(path):
        candidates = [group for group in groups.values() if group.parent_id == parent_id and group.name == name]
        if len(candidates) > 1:
            raise ValueError('目标路径存在多个同名分组，请先整理目标分组')
        if not candidates:
            missing = path[index:]
            break
        parent_id = candidates[0].pk
    if parent_id:
        access.require_groups(user, kind, [parent_id], manage=True)
    if missing:
        require_action(user, kind, 'create')
        for name in missing:
            parent_id = create_group(user, groups, kind, name, parent_id).pk
    return parent_id


def check_delete(groups, kind, group):
    if any(item.parent_id == group.pk for item in groups.values()):
        raise ValueError('请先移动或删除子分组')
    if (group.hosts if kind == 'host' else group.panels).exists():
        raise ValueError('请先将分组里的服务器移出')
    if kind == 'host':
        if len(groups) == 1:
            raise ValueError('请至少保留一个 SSH 分组')
        if any(str(group.pk) in {str(value) for value in role.get_group_perms()} for role in Role.objects.all()):
            raise ValueError('该分组仍被角色引用，请先解除关联')


def update_groups(user, action, selected, destination, name):
    with access.quota_transaction():
        user, permissions = access.permissions(user.pk)
        for kind in selected:
            require_action(user, kind, action)
            if action != 'create':
                access.require_groups(user, kind, [selected[kind]], manage=True)
        trees = {kind: {group.pk: group for group in access.group_model(kind).objects.select_for_update().order_by('pk')}
                 for kind in KINDS if user.is_supper or VIEW[kind] in permissions}
        visible_paths = {}
        for kind, tree in trees.items():
            for pk in access.group_ids(user, kind):
                if pk in tree:
                    path = tuple(group_path(tree, tree[pk]))
                    visible_paths.setdefault(path, []).append((kind, pk))
        source_path = []
        if action != 'create':
            if any(pk not in trees[kind] for kind, pk in selected.items()):
                raise ValueError('分组已变化，请刷新后重试')
            first_kind = next(iter(selected))
            source_path = group_path(trees[first_kind], trees[first_kind][selected[first_kind]])
            if set(visible_paths.get(tuple(source_path), [])) != set(selected.items()):
                raise ValueError('分组已变化或同名分组有冲突，请刷新后重试')
        if action in ('create', 'move') and destination and tuple(destination) not in visible_paths:
            raise ValueError('目标分组已变化或无权访问，请刷新后重试')
        if action == 'move' and destination[:len(source_path)] == source_path:
            raise ValueError('不能将分组移到自身或其子分组下')

        if action == 'delete':
            path = source_path[:-1]
        elif action == 'rename':
            path = [*source_path[:-1], name]
        elif action == 'move':
            path = [*destination, source_path[-1]]
        else:
            path = [*destination, name]
        if action != 'delete' and path != source_path and tuple(path) in visible_paths:
            raise ValueError('目标层级已有同名分组')

        result = {}
        for kind in KINDS:
            if kind not in selected:
                continue
            tree = trees[kind]
            group = tree.get(selected[kind])
            if action == 'create':
                parent_id = resolve_parent(user, tree, kind, destination)
                group = create_group(user, tree, kind, name, parent_id)
            elif action == 'delete':
                check_delete(tree, kind, group)
                group.delete()
                ResourceGroupOwner.objects.filter(kind=kind, group_id=selected[kind]).delete()
                continue
            else:
                access.require_groups(user, kind, descendants(tree, group.pk), manage=True)
                parent_id = resolve_parent(user, tree, kind, destination) if action == 'move' else group.parent_id
                next_name = name if action == 'rename' else group.name
                check_name(type(group), parent_id, next_name, group.pk)
                group.name, group.parent_id = next_name, parent_id
                group.save(update_fields=['name', 'parent_id'])
            result[kind] = group.pk

        return {'groups': result, 'path': path}


def destination_path(data):
    path = data.get('destination', [])
    if not isinstance(path, list) or any(not isinstance(part, str) or not part or len(part) > 50 for part in path):
        raise ValueError('目标分组无效')
    return path


def move_server(user, host_id, panel_ids, path):
    with access.quota_transaction():
        user, permissions = access.permissions(user.pk)
        if host_id:
            host_action = 'host.group.move' if 'host.group.move' in permissions else 'host.host.edit'
            access.require(user, VIEW['host'], host_action)
        if panel_ids:
            access.require(user, VIEW['panel'], 'baota.panel.edit')

        selections = {'host': [host_id] if host_id else [], 'panel': panel_ids}
        resources = {}
        for kind, ids in selections.items():
            access.require_resources(user, kind, ids, manage=True)
            resources[kind] = list(access.model(kind).objects.select_for_update().filter(pk__in=ids).order_by('pk'))
            if len(resources[kind]) != len(ids):
                raise ValueError('服务器接入已变化，请刷新后重试')
            if not user.is_supper and any(access.owner_id(kind, item) != user.pk for item in resources[kind]):
                access.reject(user, '仅资源归属账号或管理员可移动服务器分组')

        links = ResourceMonitorPreference.objects
        if host_id:
            linked_panels = set(links.filter(linked_host_id=host_id).values_list('panel_id', flat=True))
            if linked_panels != set(panel_ids):
                raise ValueError('服务器的接入记录已变化或超出管理范围，请刷新后重试')
        elif len(panel_ids) != 1 or links.filter(panel_id__in=panel_ids, linked_host_id__isnull=False).exists():
            raise ValueError('服务器的接入记录已变化或超出管理范围，请刷新后重试')

        trees = {kind: {group.pk: group for group in access.group_model(kind).objects.select_for_update().order_by('pk')}
                 for kind in KINDS if user.is_supper or VIEW[kind] in permissions}
        if not any(group_path(tree, tree[pk]) == path for kind, tree in trees.items()
                   for pk in access.group_ids(user, kind) if pk in tree):
            raise ValueError('目标分组已变化或无权访问，请刷新后重试')
        target = {kind: resolve_parent(user, trees[kind], kind, path) for kind in KINDS if resources[kind]}
        if host_id:
            host = resources['host'][0]
            preserved = list(host.groups.exclude(pk__in=access.group_ids(user, 'host', manage=True))
                             .values_list('pk', flat=True))
            host.groups.set([*preserved, target['host']])
        if panel_ids:
            access.model('panel').objects.filter(pk__in=panel_ids).update(group_id=target['panel'])
    return {'path': path}


class ServerMembershipView(View):
    @auth('host.group.move|host.host.edit|baota.panel.edit')
    def post(self, request):
        try:
            data = parse_body(request)
            host_id = positive_id(data.get('host_id'), required=False)
            panel_ids = data.get('panel_ids', [])
            access.identifiers(panel_ids)
            path = destination_path(data)
            if not path or not (host_id or panel_ids) or len(set(panel_ids)) != len(panel_ids):
                raise ValueError('请选择服务器和目标分组')
            return json_response(move_server(request.user, host_id, panel_ids, path))
        except ValueError as exc:
            return json_response(error=str(exc))
        except IntegrityError:
            return json_response(error='服务器或分组已变化，请刷新后重试')


class ServerGroupsView(View):
    @auth('host.group.add|host.group.edit|host.group.move|host.group.del|baota.group.manage')
    def post(self, request):
        try:
            data = parse_body(request)
            action = data.get('action')
            if not isinstance(action, str) or action not in HOST_ACTIONS:
                raise ValueError('分组操作无效')
            selected = data.get('groups')
            if not isinstance(selected, dict) or not selected or not set(selected).issubset(KINDS):
                raise ValueError('请选择分组')
            if action == 'create':
                if any(value is not None for value in selected.values()):
                    raise ValueError('新增分组参数无效')
            else:
                selected = {kind: positive_id(pk) for kind, pk in selected.items()}
            destination = destination_path(data)
            name = text(data, 'name', '分组名称', 50) if action in ('create', 'rename') else None
            return json_response(update_groups(request.user, action, selected, destination, name))
        except ValueError as exc:
            return json_response(error=str(exc))
        except IntegrityError:
            return json_response(error='分组已变化，请刷新后重试')
