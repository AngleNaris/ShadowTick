@echo off
setlocal
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0..\ShadowTick.exe" "%~dp0shadowtick-cli.mjs" %*
exit /b %errorlevel%
