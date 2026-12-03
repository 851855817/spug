import time

from django.test import TestCase

from apps.account.models import ResourceGroupOwner, Role, User
from apps.baota.models import Panel, PanelGroup
from apps.host.models import Group


class ServerGroupTests(TestCase):
    def setUp(self):
        self.admin = self.user('admin', admin=True)
        self.default = Group.objects.create(name='Default')

    def user(self, name, admin=False):
        return User.objects.create(username=name, is_supper=admin, access_token=name.ljust(32, 'x'),
                                   token_expired=int(time.time()) + 3600)

    def change(self, action, groups, user=None, **data):
        response = self.client.post('/baota/server-groups/', dict(action=action, groups=groups, **data),
                                    content_type='application/json', HTTP_X_TOKEN=(user or self.admin).access_token)
        self.assertEqual(response.status_code, 200)
        return response.json()

    def create(self, name, destination=None):
        result = self.change('create', {'host': None, 'panel': None}, name=name, destination=destination or [])
        self.assertFalse(result['error'], result)
        return result['data']['groups']

    def test_two_sources_are_created_moved_renamed_and_deleted_together(self):
        parent = self.create('客户')
        ids = self.create('生产', ['客户'])
        self.assertEqual(Group.objects.get(pk=ids['host']).parent_id, parent['host'])
        self.assertFalse(self.change('move', ids, destination=[])['error'])
        self.assertFalse(self.change('rename', ids, name='测试')['error'])
        self.assertTrue(Group.objects.filter(pk=ids['host'], parent_id=0, name='测试').exists())
        self.assertTrue(PanelGroup.objects.filter(pk=ids['panel'], parent_id=None, name='测试').exists())
        self.assertFalse(self.change('delete', ids)['error'])
        self.assertFalse(Group.objects.filter(pk=ids['host']).exists())
        self.assertFalse(PanelGroup.objects.filter(pk=ids['panel']).exists())

    def test_move_can_create_the_missing_destination_for_one_source(self):
        ids = self.create('生产')
        parent = PanelGroup.objects.create(name='客户')
        self.assertFalse(self.change('move', ids, destination=['客户'])['error'])
        self.assertTrue(Group.objects.filter(name='客户', pk=Group.objects.get(pk=ids['host']).parent_id).exists())
        self.assertEqual(PanelGroup.objects.get(pk=ids['panel']).parent_id, parent.pk)

    def test_nonempty_group_does_not_delete_the_empty_matching_side(self):
        ids = self.create('使用中')
        Panel.objects.create(name='fixture', url='https://example.test', username='fixture', password_ciphertext='fixture',
                             created_by=self.admin, group_id=ids['panel'])
        self.assertIn('服务器', self.change('delete', ids)['error'])
        self.assertTrue(Group.objects.filter(pk=ids['host']).exists())
        self.assertTrue(PanelGroup.objects.filter(pk=ids['panel']).exists())

    def test_incomplete_selection_and_moves_into_descendants_are_rejected(self):
        ids = self.create('客户')
        self.create('测试', ['客户'])
        self.assertTrue(self.change('rename', {'host': ids['host']}, name='绕过另一边')['error'])
        self.assertTrue(self.change('move', ids, destination=['客户', '测试'])['error'])
        self.assertEqual(Group.objects.get(pk=ids['host']).name, '客户')
        self.assertEqual(PanelGroup.objects.get(pk=ids['panel']).parent_id, None)

    def test_a_manager_cannot_change_foreign_groups_or_move_foreign_descendants(self):
        editor = self.user('editor')
        role = Role.objects.create(name='Editor', page_perms={'host': {'host': ['view'], 'group': ['view', 'edit', 'move']}})
        editor.roles.add(role)
        owned = Group.objects.create(name='我的分组')
        Group.objects.create(name='他人子分组', parent_id=owned.pk)
        ResourceGroupOwner.objects.create(kind='host', group_id=owned.pk, owner=editor)
        self.assertTrue(self.change('rename', {'host': self.default.pk}, user=editor, name='外部修改')['error'])
        self.assertTrue(self.change('rename', {'host': owned.pk}, user=editor, name='企图移动子分组')['error'])
        self.assertEqual(Group.objects.get(pk=owned.pk).name, '我的分组')
        self.assertFalse(self.change('move', {'host': owned.pk}, user=editor, destination=[])['data'])

    def test_conflict_on_one_side_rolls_back_the_other(self):
        ids = self.create('生产')
        PanelGroup.objects.create(name='已有')
        self.assertIn('同名', self.change('rename', ids, name='已有')['error'])
        self.assertEqual(Group.objects.get(pk=ids['host']).name, '生产')
