# Le projet Python 0.3.19 impose Metal avant de charger le sous-projet llama.cpp.
# Ce fichier est inclus après project() pour rétablir le calcul sur processeur.
if(APPLE AND PROJECT_NAME STREQUAL "llama.cpp")
  set(GGML_METAL OFF CACHE BOOL "Moteur de secours CPU" FORCE)
  set(GGML_METAL_EMBED_LIBRARY OFF CACHE BOOL "Sans bibliothèque Metal" FORCE)
  # Dot utilise un GGUF local. Aucun serveur ni client de téléchargement dans ce moteur.
  set(LLAMA_OPENSSL OFF CACHE BOOL "Sans les fonctions HTTPS facultatives de llama.cpp" FORCE)
  message(STATUS "Dot macOS : CPU uniquement, modèle local")
endif()
