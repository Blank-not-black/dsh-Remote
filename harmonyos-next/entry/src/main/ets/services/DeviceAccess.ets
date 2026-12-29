import type { Gateway } from './Gateway';
import { util } from '@kit.ArkTS';
import { DeviceEnvelope, signedRequest, decode64 } from './DeviceIdentity';
import { computerId, computerName, personalDevice } from './DeviceHub';

export interface RoleChoice {
  role: string;
  scope?: string;
}

export interface Controller {
  roleVersion?: string;
  roleSeq?: number;
  scope?: string;
  roleConflict?: RoleChoice[];
  roleSuspended?: boolean;
  id: string;
  name: string;
  role: string;
}

export interface PendingController extends Controller {
  device: string;
  status: string;
  known?: boolean;
  join?: boolean;
}

export interface JoinComputer {
  autoName?: boolean;
  seq?: number;
  urls?: string[];
  token?: string;
  encrypted?: boolean;
  id: string;
  name: string;
}

interface JoinRequest {
  host: JoinComputer;
}

interface JoinCommand {
  action: string;
  request: string;
}

interface JoinApproval {
  host: string;
  response: string;
}

export function joinComputer(request: string, expected: string): string {
  if (typeof request !== 'string' || !/^dtr1\.[\w-]{60,8192}$/.test(request)) throw new Error('INVALID_TREE');
  const text = util.TextDecoder.create('utf-8', { fatal: true }).decodeToString(decode64(request.slice(5)));
  const data = JSON.parse(text) as JoinRequest;
  if (!computerId(expected) || data?.host?.id !== expected) throw new Error('HOST_CHANGED');
  return computerName(data.host.name) || '电脑 ' + expected.slice(-6).toUpperCase();
}

export async function approveComputer(gateway: Gateway, request: string, target: string,
  valid: () => boolean): Promise<string> {
  joinComputer(request, target);
  const source = gateway.connection.computerId;
  const command: JoinCommand = { action: 'approveHost', request: request };
  if (!valid() || !source || source === target || !personalDevice(gateway.connection.token)) throw new Error('HOST_CHANGED');
  const challenge = await gateway.deviceRequest({ action: 'challenge' });
  const result = await signedRequest<JoinApproval>(challenge, source, '', '', command,
    (input: DeviceEnvelope) => {
      if (!valid()) throw new Error('CANCELLED');
      return gateway.deviceRequest(input);
    });
  if (!valid() || typeof result.response !== 'string' || !/^dta1\.[\w-]{87}\.[\w-]+$/.test(result.response)) {
    throw new Error('INVALID_TREE');
  }
  return result.response;
}

export interface AccessReply {
  account?: string;
  retiredHosts?: string[];
  host: string;
  blob?: string;
  hosts?: JoinComputer[];
  device: string;
  devices: Controller[];
  pending?: PendingController;
}

export interface DeviceAccess {
  host?: string;
  device: string;
  manager: boolean;
  devices: Controller[];
  pending?: PendingController;
}

export interface DeviceCommand {
  action: string;
  blobs?: string[];
  expectedRoleVersion?: string;
  resolveConflict?: boolean;
  id?: string;
  device?: string;
  role?: string;
}

export function roleName(role: string): string {
  if (role === 'manager') return '管理设备';
  if (role === 'personal') return '普通设备';
  if (role === 'limited') return '受限设备';
  return '';
}

export function readAccess(reply: AccessReply, current: string): DeviceAccess {
  if (!computerId(current) || reply?.device !== current || !Array.isArray(reply.devices) ||
    reply.devices.length > 256) throw new Error('INVALID_TREE');
  const devices: Controller[] = [];
  const seen = new Set<string>();
  let found = false;
  let manager = false;
  for (const entry of reply.devices) {
    if (!computerId(entry?.id) || seen.has(entry.id) || !roleName(entry.role)) throw new Error('INVALID_TREE');
    seen.add(entry.id);
    const row: Controller = { id: entry.id, name: computerName(entry.name) || '未命名设备', role: entry.role };
    if (entry.scope !== undefined) {
      if (!computerId(entry.scope)) throw new Error('INVALID_TREE');
      row.scope = entry.scope;
    }
    if (entry.roleSeq !== undefined) {
      if (!Number.isSafeInteger(entry.roleSeq) || entry.roleSeq < 1) throw new Error('INVALID_TREE');
      row.roleSeq = entry.roleSeq;
    }
    // A non-manager sees the suspended projection, without the private choices.
    if (entry.roleSuspended === true) {
      if (entry.id === current || entry.role !== 'limited') throw new Error('INVALID_TREE');
      row.roleSuspended = true;
    }
    if (entry.roleVersion !== undefined) {
      if (!computerId(entry.roleVersion)) throw new Error('INVALID_TREE');
      row.roleVersion = entry.roleVersion;
    }
    if (entry.roleConflict !== undefined) {
      if (!row.roleVersion || !Array.isArray(entry.roleConflict) || !entry.roleConflict.length ||
        entry.roleConflict.length > 256) throw new Error('INVALID_TREE');
      const choices: RoleChoice[] = [];
      for (const item of entry.roleConflict) {
        if (!roleName(item?.role) || (item.scope !== undefined && !computerId(item.scope))) throw new Error('INVALID_TREE');
        choices.push({ role: item.role, scope: item.scope });
      }
      row.roleConflict = choices;
    }
    devices.push(row);
    if (entry.id === current) {
      manager = entry.role === 'manager' && !row.roleSuspended;
      found = true;
    }
  }
  if (!found) throw new Error('INVALID_TREE');
  const p = reply.pending;
  let pending: PendingController | undefined;
  if (manager && p && !p.join && p.status === 'waiting' && typeof p.id === 'string' && /^[\w-]{22}$/.test(p.id) &&
    p.device !== current && computerId(p.device) && roleName(p.role)) {
    pending = { id: p.id, name: computerName(p.name) || '新设备', device: p.device, status: p.status,
      role: p.role, known: p.known === true };
  }
  // Do not put the account packet, billing records or other hosts' credentials in ArkUI state.
  return { host: reply.host, device: current, devices: devices, manager: manager, pending: pending };
}

export function allowedCommand(view: DeviceAccess, input: DeviceCommand): boolean {
  if (!view.manager || !input.id || input.id === view.device) return false;
  if (input.action === 'decidePair') return view.pending?.id === input.id && view.pending.device === input.device &&
    (input.role === 'deny' || input.role === view.pending.role);
  const target = view.devices.find(device => device.id === input.id);
  if (!target) return false;
  if (input.action === 'revoke') return true;
  const move = input.role === 'limited' && !!target.scope && !!view.host && view.host !== target.scope;
  return input.action === 'setRole' && !!roleName(input.role ?? '') &&
    input.expectedRoleVersion === target.roleVersion && (target.roleConflict ?
    !!target.roleVersion && input.resolveConflict === true : (input.role !== target.role || move) && !input.resolveConflict);
}

export function roleCommand(row: Controller, role: string): DeviceCommand {
  const command: DeviceCommand = { action: 'setRole', id: row.id, role: role };
  if (row.roleVersion) command.expectedRoleVersion = row.roleVersion;
  if (row.roleConflict) command.resolveConflict = true;
  return command;
}

export type ExchangeDevices = (ids: string[], blob: string, reply: AccessReply, view: DeviceAccess) => Promise<string[]>;

// The byte budget applies to one signed command, not to the whole round.
// A full-size individual packet fits the gateway's envelope. Never discard
// the last peer of a recurring batch just because earlier replies are large.
export function exchangeBatches(replies: string[]): string[][] {
  const batches: string[][] = [];
  let batch: string[] = [];
  let bytes = 0;
  for (const packet of replies) {
    if (!packet || packet.length > 196608) continue;
    if (batch.length && (bytes + packet.length > 180000 || batch.length >= 12)) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(packet);
    bytes += packet.length;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

export type ReceiveRoutes = (reply: AccessReply, view: DeviceAccess) => void;

export async function accessRequest(gateway: Gateway, command: DeviceCommand, exchange?: ExchangeDevices,
  receive?: ReceiveRoutes): Promise<DeviceAccess> {
  const host = gateway.connection.computerId;
  const device = personalDevice(gateway.connection.token);
  if (!host || !device) throw new Error('OWNER_REQUIRED');
  const challenge = await gateway.deviceRequest({ action: 'challenge' });
  const value = await signedRequest<AccessReply>(challenge, host, '', '', command,
    (data: DeviceEnvelope) => gateway.deviceRequest(data));
  if (command.action === 'decidePair') return accessRequest(gateway, { action: 'sync' }, exchange, receive);
  if (value.host !== host) throw new Error('HOST_CHANGED');
  const view = readAccess(value, device);
  if (receive) receive(value, view);
  if (exchange && typeof value.blob === 'string' && value.blob.length <= 196608 && Array.isArray(value.hosts)) {
    const peers = value.hosts.filter(entry => computerId(entry?.id) && entry.id !== host).map(entry => entry.id);
    if (peers.length) {
      const replies = await exchange(peers, value.blob, value, view);
      let latest = view;
      for (const batch of exchangeBatches(replies)) {
        latest = await accessRequest(gateway, { action: 'sync', blobs: batch }, undefined, receive);
      }
      return latest;
    }
  }
  return view;
}
