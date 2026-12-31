import type { IMeldEncryptPluginSettings } from "../../settings/MeldEncryptPluginSettings.ts";
import MeldEncrypt from "../../main.ts";
import { IMeldEncryptPluginFeature } from "../IMeldEncryptPluginFeature.ts";
import { EncryptedMarkdownView } from "./EncryptedMarkdownView.ts";
import { FileSystemAdapter, MarkdownView, Notice, Platform, TFolder, normalizePath, TFile } from "obsidian";
import type { Menu } from 'obsidian';
import PluginPasswordModal from "../../PluginPasswordModal.ts";
import { PasswordAndHint, SessionPasswordService } from "../../services/SessionPasswordService.ts";
import { FileDataHelper, JsonFileEncoding } from "../../services/FileDataHelper.ts";
import { ENCRYPTED_FILE_EXTENSIONS, ENCRYPTED_FILE_EXTENSION_DEFAULT } from "../../services/Constants.ts";
import { AutoLockService } from "../../services/AutoLockService.ts";
import { WindowsHello } from "../../services/WindowsHello.ts";
import { TouchID } from "../../services/TouchID.ts";

function validMinutes(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 1440;
}

export default class FeatureWholeNoteEncryptV2 implements IMeldEncryptPluginFeature {

	plugin: MeldEncrypt;

	private statusIndicator: HTMLElement;

	private settings: IMeldEncryptPluginSettings;
	private autoLock = new AutoLockService();
	private vaultUnlock?: TouchID | WindowsHello;

	async onload( plugin: MeldEncrypt, settings: IMeldEncryptPluginSettings ) {
		this.settings = settings;
		this.plugin = plugin;
		const options = settings.featureWholeNoteEncrypt;
		options.autoLock = options.autoLock === true;
		if (!validMinutes(options.autoLockMinutes)) options.autoLockMinutes = 5;
		this.autoLock.configure(options.autoLock, options.autoLockMinutes);
		
		this.plugin.addRibbonIcon( 'file-lock-2', 'New encrypted note', async (ev)=>{
			await this.processCreateNewEncryptedNoteCommand( this.getDefaultFileFolder() );
		});

		this.plugin.addRibbonIcon( 'book-lock', 'Lock and close all open encrypted notes', ()=>{
			this.autoLock.lockAll();
		});

		this.plugin.addCommand({
			id: 'create-new-note',
			name: 'Create new encrypted note',
			icon: 'file-lock-2',
			callback: async () => { await this.processCreateNewEncryptedNoteCommand( this.getDefaultFileFolder() ); },
		});

		this.plugin.addCommand({
			id: 'close-and-forget',
			name: 'Lock and close all open encrypted notes',
			icon: 'book-lock',
			callback: () => this.autoLock.lockAll(),
		});
		
		this.plugin.registerEvent(
			this.plugin.app.workspace.on( 'file-menu', (menu, file) => {
				if (file instanceof TFolder){
					menu.addItem( (item) => {
						item
							.setTitle('New encrypted note')
							.setIcon('file-lock-2')
							.onClick( () => this.processCreateNewEncryptedNoteCommand( file ) );
						}
					);
				}
			})
		);

		// configure status indicator
		this.statusIndicator = this.plugin.addStatusBarItem();
		this.statusIndicator.hide();
		this.statusIndicator.setText('🔐');

		// editor context menu
		this.plugin.registerEvent( this.plugin.app.workspace.on('editor-menu', (menu, editor, view) => {
			if( view.file == null || !ENCRYPTED_FILE_EXTENSIONS.includes( view.file.extension ) ){
				return;
			}
			if (view instanceof EncryptedMarkdownView){
				this.addEncryptedNoteMenuItems(menu, view);
			}
		}));

		this.plugin.registerEvent( this.plugin.app.workspace.on('file-menu', (menu, file) => {
			if ( !(file instanceof TFile) ){
				return
			}
			if( !ENCRYPTED_FILE_EXTENSIONS.includes( file.extension ) ){
				return;
			}

			const view = this.plugin.app.workspace.getActiveViewOfType( EncryptedMarkdownView );
			if (view == null || view.file != file){
				return;
			}

			this.addEncryptedNoteMenuItems(menu, view);
		}))


		const vault = plugin.app.vault;
		if (Platform.isDesktop && Platform.isDesktopApp && Platform.isWin && vault.adapter instanceof FileSystemAdapter) {
			this.vaultUnlock = new WindowsHello(plugin.app, vault.adapter.getBasePath());
		} else if (Platform.isDesktop && Platform.isDesktopApp && Platform.isMacOS && vault.adapter instanceof FileSystemAdapter) {
			const touchID = this.vaultUnlock = new TouchID(plugin.app, vault.adapter.getBasePath());
			plugin.registerEvent(vault.on('rename', (_, oldPath) => { touchID.forget(oldPath); }));
			plugin.registerEvent(vault.on('delete', file => { touchID.forget(file.path); }));
		}

		// register view
		this.plugin.registerView( EncryptedMarkdownView.VIEW_TYPE, (leaf) => {
			const view = new EncryptedMarkdownView(leaf);
			view.vaultUnlock = this.vaultUnlock;
			if (this.vaultUnlock instanceof TouchID) view.touchID = this.vaultUnlock;
			view.register(() => view.cancelTouchID());
			view.autoLock = this.autoLock;
			this.autoLock.track(view);
			return view;
		});
		this.plugin.registerExtensions( ENCRYPTED_FILE_EXTENSIONS, EncryptedMarkdownView.VIEW_TYPE );

		// show status indicator for encrypted files, hide for others
		this.plugin.registerEvent( this.plugin.app.workspace.on('active-leaf-change', () => {
			const view = this.plugin.app.workspace.getActiveViewOfType(EncryptedMarkdownView);
			if (view == null){
				this.statusIndicator.hide();
				return;
			}
			this.statusIndicator.show();
		}));

		// make sure the view is the right type
		this.plugin.registerEvent(

            this.plugin.app.workspace.on('active-leaf-change', async (leaf) => {
				if ( leaf == null ){
					return;
				}
				
				if ( leaf.view instanceof EncryptedMarkdownView ){
					// correct view already active
					return;
				}

				if ( leaf.view instanceof MarkdownView ){

					const file = leaf.view.file;
					if ( file == null ){
						return;
					}
					
					if ( ENCRYPTED_FILE_EXTENSIONS.includes( file.extension ) ){
						// file is encrypted but has the wrong view type
						const viewState = leaf.getViewState();
						viewState.type = EncryptedMarkdownView.VIEW_TYPE;
						
						await leaf.setViewState( viewState );

						return;
					}

				}

			} )
		);

	}

	private addEncryptedNoteMenuItems(menu: Menu, view: EncryptedMarkdownView): void {
		view.addTouchIDMenuItem(menu);
		menu.addItem(item => {
			item
				.setTitle('Change password')
				.setIcon('key-round')
				.onClick(async () => { await view.changePassword(); });
		});
		menu.addItem(item => {
			item
				.setTitle('Lock & close')
				.setIcon('lock')
				.onClick(() => { view.lockAndClose(); });
		});
	}

	private getDefaultFileFolder() : TFolder {
		const activeFile = this.plugin.app.workspace.getActiveFile();

		if (activeFile != null){
			return this.plugin.app.fileManager.getNewFileParent(activeFile.path);
		}else{
			return this.plugin.app.fileManager.getNewFileParent('');
		}
	}

	private async processCreateNewEncryptedNoteCommand( parentFolder: TFolder ) : Promise<void> {
		
		const newFilename = window.moment().format( `[Untitled] YYYYMMDD hhmmss[.${ENCRYPTED_FILE_EXTENSION_DEFAULT}]`);
		const newFilepath = normalizePath( parentFolder.path + "/" + newFilename );
		
		const pwm = new PluginPasswordModal(
			this.plugin.app, 'Encrypt note', true, this.settings?.confirmPassword ?? true,
			await SessionPasswordService.getByPathAsync(newFilepath)
		);
		let pwh: PasswordAndHint;
		try { pwh = await pwm.openAsync(); } catch { return; }

		if ( !pwh.password.length ){
			new Notice('A password is required to create an encrypted note');
			return;
		}

		// create the new file
		const fileData = await FileDataHelper.encrypt( pwh.password, pwh.hint, '' )
		const fileContents = JsonFileEncoding.encode( fileData );
		const file = await this.plugin.app.vault.create( newFilepath, fileContents );
		
		// cache the password
		SessionPasswordService.putByFile( pwh, file );

		// open the file
		const leaf = this.plugin.app.workspace.getLeaf( true );
		await leaf.openFile( file );

	}

	onunload() { this.autoLock.configure(false, 0); }

	getSettingDefinitions(save: () => Promise<void>): import("obsidian").SettingDefinitionItem[] {
		// Obsidian indexes these definitions before the feature loads. Read settings at render time.
		return [
			{
				name: Platform.isWin ? 'Windows Hello · 全库解锁' : 'Touch ID · 全库解锁',
				desc: Platform.isWin
					? '仅限这台电脑。选择 Vault，下一次用密码打开加密笔记或解锁 Diary 时完成 Windows Hello 验证。上锁前，同密码的笔记和日记共用一次解锁。关闭会移除本机全库绑定。'
					: '仅限这台 Mac。开启密码记忆并选择 Vault，下一次用密码打开加密笔记或解锁 Diary 时按指纹绑定。上锁前，同密码的笔记和日记共用一次解锁。关闭会移除全库绑定。',
				visible: () => Platform.isDesktop && Platform.isDesktopApp && (Platform.isMacOS || Platform.isWin),
				render: row => {
					const provider = this.vaultUnlock;
					if (!provider) return;
					const status = () => {
						const state = provider.vaultState;
						row.setName(provider.name + ' · 全库解锁' + (state === 'off' ? '' : state === 'pending' ? '（待绑定）' : '（已绑定）'));
					};
					status();
					row.addToggle(toggle => toggle.setValue(provider.vaultState !== 'off').onChange(enabled => {
						if (enabled && !SessionPasswordService.usesVaultCache) {
							new Notice('请先打开密码记忆，并将记忆范围设为全库。');
						} else if (provider.setVaultEnabled(enabled)) {
							SessionPasswordService.clear();
							new Notice(enabled ? '下次用密码解锁整篇笔记或日记后，请按系统提示完成绑定。' : '已移除本机全库指纹绑定。');
						}
						toggle.setValue(provider.vaultState !== 'off');
						status();
					}));
				},
			},
			{
				name: 'Auto-lock encrypted notes',
				desc: 'Lock all open encrypted notes after inactivity or a detected screen lock (supported desktops only). Keychain and external file passwords will not open notes automatically.',
				render: row => {
					const options = this.settings.featureWholeNoteEncrypt;
					row.addToggle(toggle => toggle.setValue(!!options.autoLock).onChange(async enabled => {
						options.autoLock = enabled;
						this.autoLock.configure(enabled, options.autoLockMinutes ?? 5);
						await save();
					}));
				},
			},
			{
				name: 'Auto-lock timeout',
				desc: 'Minutes without activity in an encrypted note (1–1440). Default: 5.',
				render: row => { row.addText(text => {
					const options = this.settings.featureWholeNoteEncrypt;
					text.inputEl.inputMode = 'numeric';
					text.setValue(String(options.autoLockMinutes ?? 5));
					text.inputEl.addEventListener('change', () => {
						const value = Number(text.getValue());
						if (!validMinutes(value)) {
							new Notice('Enter a whole number of minutes from 1 to 1440.');
							text.setValue(String(options.autoLockMinutes ?? 5));
							return;
						}
						options.autoLockMinutes = value;
						this.autoLock.configure(!!options.autoLock, value);
						void save().catch(() => new Notice('Could not save the auto-lock timeout. Check vault permissions.'));
					});
				}); },
			},
		];
	}

}
