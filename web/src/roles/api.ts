import type { QueryClient } from '@tanstack/react-query';
import type { RoleDef, RoleInput, RoleSummary } from '@shortline/shared';
import { api } from '../api/client';

// The request paths for roles. Ids come from the address (decoded by the router), so each is encoded: an id such as
// `../me` stays one path segment and is answered as a role that does not exist.
const seg = encodeURIComponent;

export const rolesKey = (appId: string) => ['roles', appId] as const;
/** Every role as read, each under `roleKey`. */
const roleViewsKey = ['role'] as const;
export const roleKey = (roleId: string) => [...roleViewsKey, roleId] as const;
/** The app's members and the role each holds, as the People page reads them. */
const appMembersKey = (appId: string) => ['members', appId] as const;

export const fetchRoles = (appId: string) => api<RoleSummary[]>('GET', `/api/apps/${seg(appId)}/roles`);
export const fetchRole = (roleId: string) => api<RoleDef>('GET', `/api/roles/${seg(roleId)}`);
export const createRole = (appId: string, input: RoleInput) => api<RoleDef>('POST', `/api/apps/${seg(appId)}/roles`, input);
export const updateRole = (roleId: string, input: RoleInput & { version: number }) => api<RoleDef>('PATCH', `/api/roles/${seg(roleId)}`, input);
export const deleteRole = (roleId: string) => api<void>('DELETE', `/api/roles/${seg(roleId)}`);

/** After a role is saved or deleted: the app's roles, its members and every role as read are fetched again where shown. */
export function refreshRoles(queryClient: QueryClient, appId: string): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: rolesKey(appId) }),
    queryClient.invalidateQueries({ queryKey: appMembersKey(appId) }),
    queryClient.invalidateQueries({ queryKey: roleViewsKey }),
  ]);
}
