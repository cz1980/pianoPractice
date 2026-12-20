@echo off
cd /d "%~dp0.."
start "" /wait "runtime\desktop\electron.exe" . --selftest
set status=%ERRORLEVEL%
type tests\last-run.txt
exit /b %status%
