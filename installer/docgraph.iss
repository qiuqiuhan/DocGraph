; DocGraph 轻量版 —— Inno Setup 安装包脚本
; 编译：ISCC.exe docgraph.iss（或直接运行同目录 build.ps1 一键打包）
; 产物：..\dist\DocGraph-Setup-<版本>.exe

#define AppName "DocGraph 轻量版"
#define AppExe "docgraph.exe"
#ifndef AppVersion
  #define AppVersion "1.1.0"
#endif
#define AppPublisher "DocGraph"

[Setup]
; AppId 固定不变，升级安装时才能识别为同一个应用（不要随便改）
AppId={{8C5B0D2E-1B7A-4B4E-9F0F-6A2E3C7D51A1}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
; 数据目录固定在 exe 同目录（data\），所以默认装到当前用户目录，免管理员、免 UAC
DefaultDirName={localappdata}\Programs\DocGraph
DefaultGroupName=DocGraph
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
OutputDir=..\dist
OutputBaseFilename=DocGraph-Setup-{#AppVersion}
SetupIconFile=app.ico
UninstallDisplayIcon={app}\{#AppExe}
UninstallDisplayName={#AppName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
; 安装/升级时如果程序正在运行，提示关闭它，避免 exe 被占用
CloseApplications=yes
RestartApplications=no
AllowNoIcons=yes
SetupLogging=yes
VersionInfoVersion={#AppVersion}.0
VersionInfoProductName=DocGraph
VersionInfoCompany={#AppPublisher}
VersionInfoDescription={#AppName} 安装程序

[Languages]
Name: "chinesesimplified"; MessagesFile: "languages\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加图标："; Flags: unchecked

[Files]
Source: "..\dist\build\{#AppExe}"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\samples\*"; DestDir: "{app}\samples"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "使用说明.txt"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\{#AppName}"; Filename: "{app}\{#AppExe}"
Name: "{group}\使用说明"; Filename: "{app}\使用说明.txt"
Name: "{group}\卸载 {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\{#AppName}"; Filename: "{app}\{#AppExe}"; Tasks: desktopicon

[Run]
Filename: "{app}\{#AppExe}"; Description: "立即启动 {#AppName}"; Flags: nowait postinstall skipifsilent

[Code]
// 卸载时询问是否连 data 目录（上传的文档、切片、分析结果、API Key）一起删掉。
// 静默卸载（/SILENT）不弹窗，默认保留数据，避免误删。
function InitializeUninstall(): Boolean;
var
  Response: Integer;
begin
  Result := True;
  if UninstallSilent then
    Exit;
  if not DirExists(ExpandConstant('{app}\data')) then
    Exit;
  Response := MsgBox('是否同时删除本机保存的文档、切片与分析结果？' + #13#10#13#10 +
    ExpandConstant('{app}\data') + #13#10#13#10 +
    '选择「否」会保留这些数据，以后重装还能继续用。', mbConfirmation, MB_YESNO or MB_DEFBUTTON2);
  if Response = IDYES then
    DelTree(ExpandConstant('{app}\data'), True, True, True);
end;