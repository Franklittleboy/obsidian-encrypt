import { afterEach, expect, it, vi } from 'vitest';
import { Platform, type App } from 'obsidian';
import { WindowsHello } from '../../src/services/WindowsHello.ts';
import { encodeBase64 } from '../../src/services/CryptoHelperV3.ts';

vi.mock('obsidian', () => ({
	Platform: { isDesktop: true, isDesktopApp: true, isWin: true },
	Notice: vi.fn(),
}));

afterEach(() => {
	vi.unstubAllGlobals();
	Platform.isWin = true;
});

function setup() {
	let stored: any = null;
	const app = {
		loadLocalStorage: () => stored,
		saveLocalStorage: (_name: string, data: unknown) => { stored = data; },
	};
	const wrapped = encodeBase64(crypto.getRandomValues(new Uint8Array(256)));
	const input: string[] = [];
	let secret = '';
	let failure: null | {code: number} = null;
	const execFile = vi.fn((_file, _args, _options, done) => ({
		stdin: {
			on: vi.fn(),
			end: (line: string) => {
				input.push(line);
				const [action, data] = line.split(':');
				if (action === 'bind') secret = data;
				done(failure, action === 'bind' ? wrapped : data === wrapped ? secret : '');
			},
		},
	}));
	vi.stubGlobal('window', { require: (id: string) => id === 'process' ? { env: { SystemRoot: 'D:\\Windows' } } : { execFile } });
	const service = (path = 'D:\\Vault') => new WindowsHello(app as unknown as App, path);
	return { service, app, execFile, input, fail: (code: number) => { failure = { code }; } };
}

it('requires a local opt-in and protects a Unicode password across restarts without passing it to PowerShell', async () => {
	const { service, app, execFile, input } = setup();
	const secret = '样本🙂 " test !';
	const signal = new AbortController().signal;
	expect(await service().bindVault(secret, signal)).toBe(false);
	expect(execFile).not.toHaveBeenCalled();
	service().setVaultEnabled(true);
	expect(await service().bindVault(secret, signal)).toBe(true);
	expect(service().vaultState).toBe('bound');
	expect(await service().unlockVault(signal)).toBe(secret);
	expect(execFile.mock.calls[0][0]).toBe('D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
	expect(execFile.mock.calls[0][1]).toEqual(execFile.mock.calls[1][1]);
	expect(JSON.stringify([input, execFile.mock.calls, app.loadLocalStorage()])).not.toContain(secret);
	expect(JSON.stringify(app.loadLocalStorage())).not.toContain(input[0].split(':')[1]);
	expect(await service('D:\\Other').unlockVault(signal)).toBe('');
	app.loadLocalStorage().sealed = 'invalid';
	expect(await service().unlockVault(signal)).toBe('');
	service().setVaultEnabled(false);
	expect(app.loadLocalStorage()).toBeNull();
});

it.each([11, 12, 13, 14])('never stores a failed or cancelled binding (stage %s)', async code => {
	const { service, fail } = setup();
	service().setVaultEnabled(true);
	fail(code);
	expect(await service().bindVault('pw', new AbortController().signal)).toBe(false);
	expect(service().vaultState).toBe('pending');
});

it('does not release credentials after cancellation, lock or off Windows', async () => {
	const { service, execFile, fail } = setup();
	const controller = new AbortController();
	service().setVaultEnabled(true);
	await service().bindVault('pw', controller.signal);
	const pending = service().unlockVault(controller.signal);
	controller.abort();
	expect(await pending).toBe('');
	fail(14);
	expect(await service().unlockVault(new AbortController().signal)).toBe('');
	expect(service().vaultState).toBe('bound');
	Platform.isWin = false;
	execFile.mockClear();
	expect(await service().unlockVault(new AbortController().signal)).toBe('');
	expect(execFile).not.toHaveBeenCalled();
});
