@echo off
rem Builds Start\Buddy.exe and Installer\DesktopBuddySetup.exe with the csc.exe that ships with Windows.
setlocal
set "HERE=%~dp0"
set "NEJC=%HERE%.."
set "CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
set "TAR=%SystemRoot%\System32\tar.exe"
set "BUILD=%HERE%build"

if exist "%BUILD%" rmdir /s /q "%BUILD%"
mkdir "%BUILD%\payload\Backend" "%BUILD%\payload\Start" "%BUILD%\payload\Assets" || goto :fail
if not exist "%NEJC%\Start" mkdir "%NEJC%\Start"

"%CSC%" /nologo /target:winexe /win32icon:"%NEJC%\Assets\helpy.ico" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll /out:"%NEJC%\Start\Buddy.exe" "%HERE%src\Common.cs" "%HERE%src\Buddy.cs" || goto :fail

rem Payload: Buddy files only. Never the user's .env (token), data, workspace or tests.
robocopy "%NEJC%\Backend" "%BUILD%\payload\Backend" /E /XD data workspace node_modules test /XF .env *.log /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 goto :fail
copy /y "%NEJC%\Start\Buddy.exe" "%BUILD%\payload\Start\" >nul || goto :fail
copy /y "%NEJC%\Assets\*.png" "%BUILD%\payload\Assets\" >nul || goto :fail
rem Version = last commit that touched the Nejc folder; the updater compares it with GitHub.
set "VERSION=unknown"
for /f %%v in ('git -C "%NEJC%" log -1 --format^=%%H -- . 2^>nul') do set "VERSION=%%v"
>"%BUILD%\payload\version.txt" echo %VERSION%
pushd "%BUILD%\payload" || goto :fail
"%TAR%" -a -c -f "%BUILD%\payload.zip" Backend Start Assets version.txt
set "TARCODE=%ERRORLEVEL%"
popd
if not "%TARCODE%"=="0" goto :fail

"%TAR%" -t -f "%BUILD%\payload.zip" | findstr /r /i "Backend/\.env$ Backend/data/ Backend/workspace/ node_modules/" && (echo NAPAKA: paket vsebuje zasebne datoteke. & goto :fail)

"%CSC%" /nologo /target:winexe /win32icon:"%NEJC%\Assets\helpy.ico" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:System.Web.Extensions.dll /out:"%HERE%DesktopBuddySetup.exe" /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /resource:"%BUILD%\payload.zip",payload.zip "%HERE%src\Common.cs" "%HERE%src\Setup.cs" "%HERE%src\Wizard.cs" || goto :fail

rmdir /s /q "%BUILD%"
echo Zgrajeno: %NEJC%\Start\Buddy.exe in %HERE%DesktopBuddySetup.exe
exit /b 0

:fail
echo Gradnja ni uspela.
exit /b 1
