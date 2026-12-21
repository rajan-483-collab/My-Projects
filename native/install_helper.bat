@echo off
setlocal EnableExtensions
rem Registers the Single Orders Bot file helper with Chrome (current Windows user only, no admin needed).
rem Works on any PC. Run it again if you move the extension folder or reinstall Python.
rem   install_helper.bat                 -> asks for the extension ID
rem   install_helper.bat <extension ID>  -> uses that ID
set "HERE=%~dp0"
set "JSON=%HERE%com.shipcube.sob_files.json"
set "BAT=%HERE%sob_host.bat"

rem -- 1. Extension ID (chrome://extensions, Developer mode on, under "Single Orders Sheet Bot")
set "EXTID=%~1"
if not defined EXTID (
  echo.
  echo Open chrome://extensions, turn on Developer mode and copy the ID shown under
  echo "Single Orders Sheet Bot" ^(32 letters, e.g. bealpnikjepgijgohdmkoblcbibnccmf^).
  echo The bot's Labels log also shows it when the helper is missing.
  echo.
  set /p "EXTID=Paste the extension ID and press Enter: "
)
if defined EXTID set "EXTID=%EXTID: =%"
set "IDOK="
if "%EXTID:~31,1%" NEQ "" if "%EXTID:~32,1%"=="" set "IDOK=1"
if defined IDOK (echo %EXTID%| findstr /r /x "[a-p]*" >nul || set "IDOK=")
if not defined IDOK cmd /c exit 1
if errorlevel 1 (
  echo.
  echo ERROR: "%EXTID%" is not an extension ID ^(it must be 32 letters a-p^). Nothing was changed.
  pause
  exit /b 1
)

rem -- 2. Find Python on this PC (py launcher first, then python on PATH)
set "PY="
for /f "usebackq delims=" %%P in (`py -3 -c "import sys;print(sys.executable)" 2^>nul`) do set "PY=%%P"
if not defined PY for /f "usebackq delims=" %%P in (`python -c "import sys;print(sys.executable)" 2^>nul`) do set "PY=%%P"
if not defined PY (
  echo.
  echo ERROR: Python was not found on this PC. Install it from https://www.python.org/downloads/
  echo ^(tick "Add python.exe to PATH"^), then run this file again. Nothing was changed.
  echo Without the helper, Merge still works: it asks you to choose the folder once.
  pause
  exit /b 1
)
echo Python: %PY%

rem -- 3. The helper needs pypdf
"%PY%" -c "import pypdf" >nul 2>&1
if errorlevel 1 (
  echo Installing pypdf ...
  "%PY%" -m pip install --user pypdf
  "%PY%" -c "import pypdf" >nul 2>&1
  if errorlevel 1 (
    echo ERROR: could not install pypdf. Run:  "%PY%" -m pip install pypdf  and try again.
    pause
    exit /b 1
  )
)

rem -- 4. sob_host.bat (starts the helper with this PC's Python)
> "%BAT%" echo @echo off
>> "%BAT%" echo "%PY%" -u "%%~dp0sob_host.py" %%*

rem -- 5. Register it with Chrome for this extension ID
set "BATJ=%BAT:\=\\%"
> "%JSON%" echo {
>> "%JSON%" echo   "name": "com.shipcube.sob_files",
>> "%JSON%" echo   "description": "Single Orders Bot - merges labels and packing slips in the extension folder",
>> "%JSON%" echo   "path": "%BATJ%",
>> "%JSON%" echo   "type": "stdio",
>> "%JSON%" echo   "allowed_origins": ["chrome-extension://%EXTID%/"]
>> "%JSON%" echo }
reg add "HKCU\Software\Google\Chrome\NativeMessagingHosts\com.shipcube.sob_files" /ve /t REG_SZ /d "%JSON%" /f >nul
if errorlevel 1 (
  echo ERROR: could not register the helper with Chrome.
  pause
  exit /b 1
)
echo.
echo Done. File helper registered for extension %EXTID%.
echo Reload the extension in chrome://extensions.
pause
