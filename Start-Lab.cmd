@echo off
setlocal
pushd "%~dp0" || exit /b 1
if not exist "dist\CacheFlow-Lab.html" (
  node tools\build.mjs
  if errorlevel 1 (
    echo Build failed. Check that Node.js 24 is installed.
    pause
    popd
    exit /b 1
  )
)
start "" "dist\CacheFlow-Lab.html"
popd
endlocal
