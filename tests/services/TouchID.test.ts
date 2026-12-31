import { afterEach, expect, it, vi } from 'vitest';
import { Platform, type App } from 'obsidian';
import { TouchID, vaultBinding } from '../../src/services/TouchID.ts';

vi.mock('obsidian', () => ({
	Platform: { isDesktop: true, isDesktopApp: true, isMacOS: true },
	Notice: vi.fn(),
}));

afterEach(() => {
	vi.unstubAllGlobals();
	Platform.isMacOS = true;
});

function setup() {
	const app = {
		loadLocalStorage: () => stored,
		saveLocalStorage: (_key: string, data: unknown) => { stored = data; },
	};
	let stored: unknown = null;
	const binding = { deviceKey: 'protected', peer: 'public', sealed: 'ciphertext' };
	const execFile = vi.fn((_file, _args, _options, done) => ({
		stdin: {
			on: vi.fn(),
			end: (line: string) => {
				const request = JSON.parse(line);
				done(null, JSON.stringify(request.binding ? 'sample password' : binding));
			},
		},
	}));
	vi.stubGlobal('window', { require: () => ({ execFile }) });
	const service = () => new TouchID(app as unknown as App, '/vault');
	return { service, app, binding, execFile };
}

it('persists only the protected binding, passes secrets by pipe and supports removal by folder', async () => {
	const { service, app, binding, execFile } = setup();
	const signal = new AbortController().signal;
	const path = 'folder/test.mdenc';
	expect(await service().bind(path, 'sample password', signal)).toBe(true);
	expect(JSON.stringify(execFile.mock.calls[0][1])).not.toContain('sample password');
	expect(app.loadLocalStorage()).toEqual({ [path]: binding });
	const reopened = service();
	expect(reopened.has(path)).toBe(true);
	expect(reopened.has('other.mdenc')).toBe(false);
	expect(await reopened.unlock(path, signal)).toBe('sample password');
	expect(reopened.forget('fold')).toBe(false);
	expect(reopened.forget('folder')).toBe(true);
	expect(app.loadLocalStorage()).toBeNull();
});

it('never persists a cancelled enrollment or invokes Swift off macOS', async () => {
	const { service, app, execFile } = setup();
	const request = new AbortController();
	const pending = service().bind('note.mdenc', 'sample password', request.signal);
	request.abort();
	expect(await pending).toBe(false);
	expect(app.loadLocalStorage()).toBeNull();
	Platform.isMacOS = false;
	execFile.mockClear();
	expect(await service().bind('note.mdenc', 'sample password', new AbortController().signal)).toBe(false);
	expect(execFile).not.toHaveBeenCalled();
});

it('keeps vault enrollment local across restarts, separate from note bindings and removable while pending', async () => {
	const { service } = setup();
	const signal = new AbortController().signal;
	expect(service().vaultState).toBe('off');
	service().setVaultEnabled(true);
	expect(service().vaultState).toBe('pending');
	const pending = service().bind(vaultBinding, 'sample password', signal);
	service().setVaultEnabled(false);
	expect(await pending).toBe(false);
	service().setVaultEnabled(true);
	expect(await service().bind(vaultBinding, 'sample password', signal)).toBe(true);
	await service().bind('note.mdenc', 'sample password', signal);
	service().forget('note.mdenc');
	expect(service().vaultState).toBe('bound');
	expect(await service().unlock(vaultBinding, signal)).toBe('sample password');
	service().setVaultEnabled(false);
	expect(service().vaultState).toBe('off');
	expect(await service().unlock(vaultBinding, signal)).toBe('');
});
