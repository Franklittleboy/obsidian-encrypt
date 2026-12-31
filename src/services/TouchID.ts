import { type App, Notice, Platform } from 'obsidian';
import source from './TouchID.swift?raw';

const storageKey = 'meld-encrypt-personal:touch-id:v1';
// A NUL cannot occur in a real file or folder name.
export const vaultBinding = '\0vault';
type Binding = { deviceKey: string; peer: string; sealed: string };

function isBinding(value: unknown): value is Binding {
	return !!value && typeof value === 'object'
		&& 'deviceKey' in value && typeof value.deviceKey === 'string'
		&& 'peer' in value && typeof value.peer === 'string'
		&& 'sealed' in value && typeof value.sealed === 'string';
}

// Pass secrets through pipes only. Never include them in arguments or diagnostics.
async function run(request: object, signal: AbortSignal): Promise<unknown> {
	if (!(Platform.isDesktop && Platform.isDesktopApp && Platform.isMacOS)) return null;
	const { execFile } = (window as Window & { require: (id: string) => unknown })
		.require('child_process') as typeof import('node:child_process');
	return new Promise(resolve => {
		const child = execFile('/usr/bin/swift', ['-e', source], {
			signal, timeout: 90000, maxBuffer: 1024 * 1024, cwd: '/',
		}, (error, stdout) => {
			if (error || signal.aborted) return resolve(null);
			try { resolve(JSON.parse(stdout)); } catch { resolve(null); }
		});
		child.stdin?.on('error', () => resolve(null));
		child.stdin?.end(JSON.stringify(request));
	});
}

export class TouchID {
	readonly name = 'Touch ID';

	bindVault(password: string, signal: AbortSignal) {
		return this.bind(vaultBinding, password, signal);
	}

	unlockVault(signal: AbortSignal) {
		return this.unlock(vaultBinding, signal);
	}

	constructor(private app: App, private vaultPath: string) {}

	private bindings(): Record<string, unknown> {
		const data: unknown = this.app.loadLocalStorage(storageKey);
		return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {};
	}

	get vaultState(): 'off' | 'pending' | 'bound' {
		const value = this.bindings()[vaultBinding];
		return isBinding(value) ? 'bound' : value === 'pending' ? 'pending' : 'off';
	}

	setVaultEnabled(enabled: boolean) {
		if (!enabled) return this.forget(vaultBinding);
		try {
			if (this.vaultState === 'off') {
				this.app.saveLocalStorage(storageKey, { ...this.bindings(), [vaultBinding]: 'pending' });
			}
			return true;
		} catch {
			new Notice('无法保存本机指纹设置，请检查本地存储。');
			return false;
		}
	}

	has(path: string) {
		try {
			return Object.prototype.hasOwnProperty.call(this.bindings(), path);
		} catch {
			// If storage fails, require manual entry instead of using a shared password.
			return true;
		}
	}

	async bind(path: string, password: string, signal: AbortSignal) {
		try {
			const result = await run({ note: this.vaultPath + '/' + path, password }, signal);
			if (signal.aborted || !isBinding(result)) return false;
			if (path === vaultBinding && this.vaultState !== 'pending') return false;
			const { deviceKey, peer, sealed } = result;
			this.app.saveLocalStorage(storageKey, { ...this.bindings(), [path]: { deviceKey, peer, sealed } });
			return true;
		} catch {
			return false;
		}
	}

	async unlock(path: string, signal: AbortSignal) {
		try {
			const binding = this.bindings()[path];
			if (!isBinding(binding)) return '';
			const result = await run({ note: this.vaultPath + '/' + path, binding }, signal);
			if (signal.aborted || typeof result !== 'string') return '';
			const saved = this.bindings()[path];
			return isBinding(saved) && saved.sealed === binding.sealed ? result : '';
		} catch {
			return '';
		}
	}

	forget(path: string) {
		try {
			const entries = Object.entries(this.bindings());
			const keep = entries.filter(([key]) => key !== path && !key.startsWith(path + '/'));
			if (keep.length === entries.length) return false;
			this.app.saveLocalStorage(storageKey, keep.length ? Object.fromEntries(keep) : null);
			return true;
		} catch {
			new Notice('Touch ID could not be removed. Check local storage and try again.');
			return false;
		}
	}
}
