@echo off
setlocal
cd /d "%~dp0.." || goto :fail
if not exist "release\START_RC2_FA.txt" goto :fail
if not exist "package-lock.json" goto :fail
node -v || goto :fail
call npm -v || goto :fail
call npm ci || goto :fail
node --test tests/candidate/*.test.mjs || goto :fail
call npm test || goto :fail
call npm run build || goto :fail
echo.
echo Build and tests completed. Dependency audit follows (nonzero may indicate vulnerabilities).
call npm audit --workspace frontend --omit=dev
echo.
echo No database migration or deployment has been executed.
pause
exit /b 0
:fail
echo Test step failed. No deployment has been attempted. Please send the output.
pause
exit /b 1
