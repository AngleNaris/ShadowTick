!macro customInstall
  IfFileExists "$EXEDIR\ai-models\whisper-large-v3-turbo\model.bin" 0 ai_models_copy_done
  IfFileExists "$EXEDIR\ai-models\separator\Kim_Vocal_2.onnx" 0 ai_models_copy_done
  CreateDirectory "$INSTDIR\resources\ai-models"
  ExecWait '"$SYSDIR\robocopy.exe" "$EXEDIR\ai-models" "$INSTDIR\resources\ai-models" /E /COPY:DAT /DCOPY:DAT /R:2 /W:2' $0
  IntCmp $0 8 ai_models_copy_failed ai_models_copy_done ai_models_copy_failed

ai_models_copy_failed:
  MessageBox MB_OK|MB_ICONEXCLAMATION "离线 AI 模型复制失败。ShadowTick 已正常安装，首次使用 AI 对齐时将自动下载模型。"

ai_models_copy_done:
!macroend
