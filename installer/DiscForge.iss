; DiscForge — Windows Installer Script (Inno Setup 6)

#ifndef AppVersion
  #define AppVersion "1.0.0"
#endif

#ifndef SourceDir
  #define SourceDir "..\dist\DiscForge"
#endif

#define AppName "DiscForge"
#define AppPublisher "DiscForge"
#define AppURL "https://github.com/Gab2006/DiscForge"
#define AppExeName "DiscForge.exe"

[Setup]
AppId={{8F4B9A6E-3D2C-4E7B-9A1F-6C8D4E2B1A90}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
AppPublisherURL={#AppURL}
AppSupportURL={#AppURL}
AppUpdatesURL={#AppURL}
DefaultDirName={autopf}\{#AppName}
DefaultGroupName={#AppName}
AllowNoIcons=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist\installer
OutputBaseFilename=DiscForge-Setup-{#AppVersion}
SetupIconFile=..\assets\discforge.ico
UninstallDisplayIcon={app}\{#AppExeName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
DisableProgramGroupPage=yes
CloseApplications=yes
CloseApplicationsFilter=*.exe
RestartApplications=no
VersionInfoVersion={#AppVersion}.0
VersionInfoProductName={#AppName}
VersionInfoDescription={#AppName} — MP3 & CD Studio Installer

[Languages]
Name: "italian"; MessagesFile: "compiler:Languages\Italian.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "spanish"; MessagesFile: "compiler:Languages\Spanish.isl"
Name: "french"; MessagesFile: "compiler:Languages\French.isl"
Name: "german"; MessagesFile: "compiler:Languages\German.isl"

[CustomMessages]
italian.CreateDesktopIcon=Crea icona sul Desktop
english.CreateDesktopIcon=Create a desktop shortcut
spanish.CreateDesktopIcon=Crear icono en el escritorio
french.CreateDesktopIcon=Créer une icône sur le Bureau
german.CreateDesktopIcon=Desktop-Symbol erstellen

italian.WebViewMissing=Microsoft Edge WebView2 Runtime non sembra installato su questo PC.%nDiscForge ne ha bisogno per mostrare l'interfaccia desktop.%n%nVuoi aprire la pagina ufficiale Microsoft per scaricarlo ora?
english.WebViewMissing=Microsoft Edge WebView2 Runtime does not appear to be installed on this PC.%nDiscForge requires it to display the desktop interface.%n%nDo you want to open the official Microsoft download page now?
spanish.WebViewMissing=Microsoft Edge WebView2 Runtime no parece estar instalado en este equipo.%nDiscForge lo necesita para mostrar la interfaz.%n%n¿Deseas abrir la página oficial de descarga de Microsoft ahora?
french.WebViewMissing=Microsoft Edge WebView2 Runtime ne semble pas être installé sur ce PC.%nDiscForge en a besoin pour afficher l'interface.%n%nVoulez-vous ouvrir la page de téléchargement officielle de Microsoft maintenant ?
german.WebViewMissing=Microsoft Edge WebView2 Runtime scheint auf diesem PC nicht installiert zu sein.%nDiscForge benötigt es für die Desktop-Oberfläche.%n%nMöchten Sie die offizielle Microsoft-Downloadseite jetzt öffnen?

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExeName}"
Name: "{group}\{cm:UninstallProgram,{#AppName}}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExeName}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(AppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent

[Code]
function HasWebView2Runtime(): Boolean;
var
  Version: String;
  Key32: String;
  Key64: String;
begin
  Key64 := 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  Key32 := 'SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  Result :=
    (RegQueryStringValue(HKEY_LOCAL_MACHINE, Key32, 'pv', Version) and (Version <> '')) or
    (RegQueryStringValue(HKEY_LOCAL_MACHINE, Key64, 'pv', Version) and (Version <> '')) or
    (RegQueryStringValue(HKEY_CURRENT_USER, Key64, 'pv', Version) and (Version <> '')) or
    (RegQueryStringValue(HKEY_CURRENT_USER, Key32, 'pv', Version) and (Version <> ''));
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ErrorCode: Integer;
begin
  if (CurStep = ssPostInstall) and (not WizardSilent()) and (not HasWebView2Runtime()) then
  begin
    if MsgBox(ExpandConstant('{cm:WebViewMissing}'), mbConfirmation, MB_YESNO) = IDYES then
    begin
      ShellExec('open', 'https://developer.microsoft.com/en-us/microsoft-edge/webview2/#download-section', '', '', SW_SHOWNORMAL, ewNoWait, ErrorCode);
    end;
  end;
end;

