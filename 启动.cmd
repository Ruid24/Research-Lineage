@echo off
setlocal
cd /d "%~dp0"
set "PYTHONUTF8=1"
set "RUNNER=python"
python -c "import sys; sys.exit(sys.version_info < (3,11))" >nul 2>nul
if not errorlevel 1 goto run
set "RUNNER=py -3"
py -3 -c "import sys; sys.exit(sys.version_info < (3,11))" >nul 2>nul
if not errorlevel 1 goto run
echo Python 3.11+ is required. Install Python or run from a conda prompt.
pause
exit /b 1
:run
if "%~1"=="" (
  %RUNNER% research.py serve
) else (
  %RUNNER% research.py -p "%~f1" serve
)
if errorlevel 1 pause
