# FrHiOS

Interface tactile pour piloter la maison depuis un petit PC sans clavier ni souris :
lumières, prises et interrupteurs (Tapo, Smart Life/Tuya, Meross…), télé Philips 55OLED809 et son Ambilight,
enceintes Google Home, musique (YouTube sans publicités, Deezer). Les appareils de chaque réseau Wi-Fi
n'apparaissent que quand l'appareil est connecté à ce réseau.

## Architecture

```
PC (Dell OptiPlex 3050, i5) + écran tactile avec haut-parleurs
└─ Arch Linux minimal (sans bureau), installé depuis l'ISO FrHiOS
   └─ sway (compositeur Wayland plein écran)
      ├─ Electron : l'interface tactile (app/) + Deezer + administration de Home Assistant
      ├─ Chromium : YouTube (connexion Google possible), avec bloqueurs de pubs
      └─ Home Assistant + serveur Matter (conteneurs Docker) : télé, Tapo, Tuya, Meross, Google Cast…
```

L'interface ne parle jamais directement aux appareils : elle parle à Home Assistant,
qui sait déjà dialoguer avec Tapo, Tuya, Android TV, etc.

## Lancer l'application

```sh
npm install        # une seule fois (télécharge Electron)
npm start          # fenêtre normale
npm run kiosk      # plein écran, curseur masqué (PC tactile)
```

Dans **Electron**, la page Musique affiche les vrais sites YouTube et Deezer (navigateurs embarqués,
une session persistante par site : on se connecte une fois). Ils restent chargés en arrière-plan,
donc la musique continue quand on change de page.

Sans Electron, l'interface fonctionne aussi dans un navigateur (les sites ne peuvent pas y être
intégrés, la page Musique revient alors au mode « coller un lien ») :

```sh
npm run web        # puis ouvrir http://127.0.0.1:8765/app/
```

Le mode démo utilise de faux appareils : rien n'est envoyé sur le réseau.

- `#home`, `#devices`, `#tv`, `#music`, `#settings` après l'adresse ouvrent directement une page.
- `?kiosk` masque le curseur de souris (ajouté automatiquement par `npm run kiosk`).

> Si Electron démarre comme un simple Node (erreur « Cannot read properties of undefined (reading
> 'commandLine') »), c'est que la variable `ELECTRON_RUN_AS_NODE` est définie, ce que fait VS Code
> pour ses sous-processus. Les scripts npm la retirent (`scripts/start.js`, fonctionne aussi sous Windows) ; en lancement manuel
> sous Linux : `env -u ELECTRON_RUN_AS_NODE electron .`, sous PowerShell : `Remove-Item Env:ELECTRON_RUN_AS_NODE`.

## Contenu de `app/`

| Fichier | Rôle |
|---|---|
| `js/app.js` | pages, navigation, actions tactiles |
| `js/backend-mock.js` | faux appareils (mode démo) |
| `js/backend-ha.js` | client WebSocket Home Assistant (même interface que le mode démo) |
| `js/setup.js` | page « Connecter des appareils » (formulaires d'ajout de Home Assistant, appareils de la maison, QR codes) |
| `js/networks.js` | appareils liés à un réseau : reconnaissance du réseau, étiquettes « Réseau : … » (voir « Appareils et réseaux ») |
| `js/wifi.js`, `js/update.js`, `js/terminal.js` | Réglages : Wi-Fi, mises à jour de FrHiOS, terminal intégré |
| `../electron/ha-local.js` | Home Assistant local : compte et jeton créés tout seuls, ajout d'appareils, Matter |
| `js/osk.js` | clavier AZERTY à l'écran (champs de l'interface **et** recherche dans YouTube/Deezer) |
| `../electron/view-preload.js` | détecte les champs de texte dans YouTube/Deezer ; rend le lecteur Deezer utilisable au doigt (n'expose rien aux sites) |
| `../assets/background.jpg` | fond d'écran, teinté en violet par le CSS (`hue-rotate`) |
| `js/music-electron.js` | page Musique dans Electron : onglets + zone où se superposent les sites |
| `js/music.js` | page Musique dans un navigateur : lecteurs intégrés officiels via des liens |
| `../electron/main.js` | fenêtre, serveur local, vues YouTube / Deezer (sessions persistantes) |
| `../electron/preload.js` | pont minimal interface ↔ processus principal |
| `../electron/youtube-window.js` | YouTube dans un vrai Chromium posé sur la page Musique (voir « YouTube ») |
| `../electron/ublock.js`, `../electron/youtube-clean/` | bloqueurs de publicités de YouTube |
| `../electron/bluetooth.js` | Bluetooth : recherche, appairage, connexion (voir « Bluetooth ») |
| `../electron/jarvis.js` | Jarvis, l'assistant vocal : installation, lancement, réglages (voir « Jarvis ») |
| `../electron/jarvis/` | Jarvis côté Python : `jarvis.py` (écoute, réponses, voix), `train_wake.py` (mot d'éveil), `setup.sh` (installation) |
| `../electron/updater.js` | mises à jour par tags GitHub (voir « Mettre à jour l'appareil ») |
| `vendor/` | bibliothèques tierces : xterm.js (terminal), qrcode-generator (QR codes), avec leurs licences |
| `js/store.js`, `js/icons.js` | réglages (localStorage), icônes SVG |
| `css/style.css` | thème sombre, cibles tactiles larges |

## Installer sur le mini PC (ISO + Ventoy)

```sh
./iso/build.sh          # construit iso/out/frhios-AAAA.MM.JJ-x86_64.iso (Docker, ~15 min la 1re fois)
./iso/test-vm.sh install  # (facultatif) l'essaie dans une machine virtuelle QEMU/UEFI
```

1. Copiez le fichier `.iso` sur la clé Ventoy (simple copie de fichier, dans la partition de données).
2. Sur le mini PC : démarrez sur la clé (touche de menu de démarrage), choisissez l'ISO dans Ventoy
   (mode normal ; si l'ISO ne démarre pas, rebootez et choisissez le **mode GRUB2** dans le menu Ventoy).
   Secure Boot doit être désactivé (ou la clé Ventoy enregistrée).
3. L'assistant d'installation tactile s'affiche : choisir le disque, confirmer l'effacement.
   Le système est copié depuis l'ISO, sans internet. Il faut un disque d'au moins **24 Go**.
4. Retirez la clé, redémarrez : FrHiOS se lance tout seul en plein écran.
5. **Réglages › Wi-Fi** : choisir le réseau et saisir le mot de passe (clavier à l'écran).
6. Home Assistant démarre tout seul (quelques minutes au premier démarrage, le temps de charger son image
   embarquée dans l'ISO, sans internet). FrHiOS crée lui-même le compte et le jeton : rien à saisir.
7. **Appareils › ＋ Ajouter** (ou Réglages › Connecter des appareils) : toucher la télé, l'Ambilight, les
   Tapo… puis saisir le code affiché sur la télé ou le compte Tapo. Voir « Home Assistant » plus bas.

Détails du système installé : utilisateur `frhios` (connexion automatique sur la console 1), mot de passe
initial `frhios` pour la maintenance au clavier (console 2 : Ctrl+Alt+F2 ; à changer avec `passwd`),
`root` verrouillé, pas de SSH. Réglages d'affichage de la machine : `/etc/frhios.conf`
(par ex. `ELECTRON_EXTRA_FLAGS="--disable-gpu"`). Réseau : NetworkManager seul (le `systemd-networkd` du profil
archiso est retiré : en double, il empêchait la mise à l'heure par Internet) ; heure : `systemd-timesyncd`.

### Matériel : Dell OptiPlex 3050 sans clavier

Si la pile de la carte mère (CR2032) est changée, le BIOS revient à ses réglages d'usine : il bloque alors au
démarrage avec une alerte « clavier absent » en attendant une touche. Les réglages se changent depuis Linux, sans
clavier, avec l'outil Dell `smbios-token-ctl` (paquet `libsmbios`, `sudo`) :

```sh
sudo pacman -S libsmbios
sudo smbios-token-ctl --token-id=0x009e --activate   # pas d'alerte « clavier absent »
sudo smbios-token-ctl --token-id=0x044e --activate   # démarrage qui continue en cas d'avertissement
sudo smbios-token-ctl --token-id=0x00a3 --activate   # rallumage après une coupure de courant
```

L'outil répond par un code d'erreur même quand il réussit : vérifier avec `sudo smbios-token-ctl --token-id=0x009e`
(« value: true »). Autre solution : F2 au démarrage › *POST Behavior* (clavier branché).

## Éteindre, terminal, zsh

- **Éteindre** : bouton au-dessus de « Réglages » (éteindre / redémarrer). Refusé hors mode kiosque
  (`npm run kiosk` ou l'ISO), pour ne pas éteindre votre PC de travail pendant le développement.
- **Terminal** : Réglages › Terminal. Vrai shell zsh (couleurs, vim, sudo…) qui reste ouvert quand on
  change de page. Le clavier à l'écran gagne une rangée Échap / Tab / Ctrl / flèches / `^C` et une
  couche de symboles (`#+=` : `| ~ \ { } [ ] $ * < >` …). Mettre à jour le système : `upg`
  (alias de `sudo pacman -Syyu --noconfirm`), mot de passe sudo : celui de `frhios`.
- **zsh / oh-my-zsh** : la version officielle d'oh-my-zsh est téléchargée pendant la construction de l'ISO
  (`iso/container-build.sh`) : rien à installer sur le PC qui construit. Le `.zshrc` est
  `iso/overlay/airootfs/usr/share/frhios/home/.zshrc` : une version **nettoyée** du vôtre (thème agnoster,
  plugin git, alias pacman/ls/git). Ont été volontairement retirés : identifiants et jetons, mot de passe
  en clair d'un alias, adresses de serveurs, outils de développement absents du mini PC, et l'alias
  `kill -9 -1`. Si vous ajoutez un alias à votre `.zshrc`, recopiez-le à la main dans ce fichier.

## Bluetooth

Réglages › **Bluetooth** › Gérer : enceintes, casques, manettes, claviers, souris.

- **Rechercher** (12 s) liste les appareils à proximité **en mode appairage** (souvent : maintenir le bouton
  Bluetooth ou marche quelques secondes). Les balises sans nom (montres, objets connectés d'autres
  personnes…) ne sont pas affichées.
- **Appairer** appaire, approuve et connecte l'appareil en une fois. Les demandes de confirmation sont
  acceptées toutes seules ; un clavier qui demande un code l'affiche en grand à l'écran (à taper sur le
  clavier, puis Entrée).
- **Mes appareils** : connecter / déconnecter, batterie quand l'appareil la donne, **Oublier** (avec
  confirmation). Un appareil approuvé se reconnecte seul quand on le rallume.
- Le son : une enceinte ou un casque connecté devient une sortie audio de PipeWire (module bluez5 de
  `pipewire-audio`, installé avec `pipewire-pulse`).

Tout passe par `bluetoothctl` (`bluez-utils`), sans droits root. Il faut un adaptateur Bluetooth : la
plupart des cartes Wi-Fi internes en ont un (Intel AX210 par exemple), les clés USB Wi-Fi rarement.
Les appareils Matter neufs utilisent aussi le Bluetooth pour leur appairage (voir « Home Assistant »).

## Jarvis (assistant vocal)

Réglages › **Jarvis** › Installer, puis dire **« Jarvis »** : il répond « Oui ? » et écoute (ou directement
« Jarvis, allume Michel », « Jarvis, qu'est-ce que je fais demain ? »). Il parle à la manière du J.A.R.V.I.S.
d'Iron Man : majordome posé, poli, pince-sans-rire, qui vouvoie (« Monsieur », « Madame » ou rien, au choix).
Quand la conversation est finie (« merci », « ok super », une commande faite, une phrase qui ne lui est pas
adressée), il cesse d'écouter. Il retient les tournures sur lesquelles vous terminez (`endings.json`) : revues
deux fois, elles closent la conversation directement. Le bouton micro de la barre du haut fait la même chose
au toucher. Pendant la conversation, les autres sons (musique, YouTube…) descendent à 5 % ; après chaque
réponse, Jarvis écoute encore 8 s : on continue la discussion sans redire « Jarvis ». On peut aussi lui
couper la parole (Réglages › Jarvis › « Couper la parole à Jarvis », une fois la voix apprise) : pendant qu'il
parle, le micro reste ouvert, et dès que l'empreinte de votre voix est reconnue — nettement distincte de sa
propre voix revenue par le haut-parleur, faute d'annulation d'écho — il se tait et écoute la suite de votre
phrase ; l'IA sait que sa réponse a été coupée.

| Étape | Où | Comment |
|---|---|---|
| Mot d'éveil « Jarvis » | tablette | empreintes vocales d'openWakeWord + petit réseau entraîné **sur l'appareil** (`train_wake.py`), puis vérification par Whisper avant de biper : une fausse alerte (télé) passe inaperçue |
| Fin de phrase, texte | tablette | Silero VAD, faster-whisper `base` (≈ 1 s) ; s'il hésite, la phrase est refaite avec `small` (≈ 3 s, plus juste) |
| Commandes d'appareils | tablette | Home Assistant (`/api/conversation/process`, reconnaissance locale, sans IA, ≈ 2 s au total). Pas les appareils d'un **autre réseau** (même règle que l'affichage), ni ceux **déconnectés** : les cibles sont vérifiées avant d'agir (`conversation/agent/homeassistant/debug`). Les **pièces** de Home Assistant marchent en entier : « éteins la chambre », « allume tout dans le salon » |
| Discussion | en ligne ou tablette | **Claude Haiku 5.5** (réponse en ≈ 1 s) ; hors ligne ou en **mode privé** : IA locale (llama.cpp) |
| Voix | tablette | Supertonic 3 (voix d'homme naturelles, ONNX, ≈ 3,5 × le temps réel sur l'OptiPlex), phrase par phrase pendant que la réponse s'écrit ; Piper en secours |

- **Claude** : se connecter une fois avec `ant auth login` dans le terminal (compte de la Console Anthropic,
  facturé à l'usage : moins d'un dollar par mois pour un usage normal avec Haiku 5.5). Le texte des questions,
  la météo, l'état des appareils et la mémoire partent alors chez Anthropic ; le son, jamais. Claude peut aussi
  commander la maison (outil `maison`, qui passe par Home Assistant).
- **IA locale** : `setup.sh` télécharge le modèle adapté à la mémoire (moins de 12 Go : Qwen 3 4B ; 12 à 28 Go :
  Gemma 4 26B-A4B compacte + Gemma 4 E4B de secours ; 28 Go et plus : Gemma 4 26B-A4B Q4). À chaque réponse,
  Jarvis prend le meilleur modèle qui tient dans la mémoire libre ; il est chargé à la demande et libéré après
  10 min. Après un ajout de mémoire, Réglages › Jarvis propose le meilleur modèle. Sur un Dell OptiPlex 3050
  (i5-7500, une barrette de 16 Go) : ≈ 7 à 9 s avant la première phrase ; une deuxième barrette (double canal)
  double à peu près la vitesse.
- **Il apprend** : à la fin d'une discussion, les faits durables (prénom, goûts, habitudes…) vont dans un carnet
  (`memory.json`), relu à chaque discussion, consultable et effaçable dans Réglages › Jarvis. Chaque « Jarvis »
  reconnu et chaque fausse alerte sont gardés, et le mot d'éveil est réentraîné quand la tablette est au repos ;
  « Apprendre ma voix » (8 « Jarvis ») accélère cela. Une détection n'est acceptée que s'il y a vraiment eu de
  la voix (Silero, ≥ 0,25 s dans la dernière seconde et demie) et que Whisper y entend « Jarvis » ; elle n'est gardée
  comme exemple juste que si une vraie demande a suivi (sinon : `user/doubt`, non utilisé).
  Ce qui a *failli* le réveiller (score ≥ 0,4 : télé, conversations) devient, au plus une fois par minute et si
  Whisper n'y entend pas « Jarvis », un exemple à refuser. **Entraînement intensif** (Réglages › Jarvis, 1 h 30 à
  3 h, `train_wake.py --big`) : 4 fois plus d'exemples, voix Supertonic en plus de Piper, phrases inventées,
  1 h 30 d'écoute simulée, 4 tours de négatifs difficiles, réseau plus grand.
- **Mémoire** : faits retenus, résumé des 15 dernières conversations et règles de réponse apprises
  (`memory.json`), donnés à l'IA à chaque discussion.
- **Voix** : `speaker.py`, empreinte de voix [WeSpeaker ResNet34-LM](https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM)
  (VoxCeleb, CC-BY-4.0, ≈ 150 ms par phrase). Profil « principal » fait des « Apprendre ma voix » puis enrichi par
  chaque phrase nettement reconnue (`speaker/`). L'IA sait si c'est l'utilisateur ou une voix inconnue (à qui elle
  ne dévoile pas la mémoire) ; avec « Voix reconnues seulement », un « Jarvis » d'une voix inconnue (série, radio)
  est ignoré.
- **Tablette** (outil `tablette` de Claude) : sortie son (« mets le son sur l'enceinte »), volume, écran affiché,
  éteindre / redémarrer la tablette (après accord, dans 10 s, via systemd-logind). Un appel d'outil que l'IA
  écrirait en texte au lieu de le faire n'est jamais lu à voix haute : Jarvis redemande le vrai appel. Une tâche
  terminée met une pastille sur « Réglages ».
- **Internet**, fait par la tablette elle-même (gratuit, outil `web`) : recherche (Bing, sinon DuckDuckGo), lecture
  de pages (texte extrait ; seuls les passages qui parlent des mots recherchés sont gardés, 4 000 caractères
  au plus, tri fait sur la tablette pour réduire ce que l'IA lit) et météo (Open-Meteo, sans clé). Seulement des pages publiques :
  jamais le réseau local (box, Home Assistant, la tablette), chaque redirection revérifiée ; en lecture (GET, sans
  cookies), 1,5 Mo et 12 s par page. Le contenu des pages n'est que de l'information : après une lecture du web,
  seules les actions sans risque (son, volume, écran, liste des tâches) restent permises dans la même réponse.
  Limite : les sites qui n'affichent rien sans JavaScript (scores en direct…) restent vides. L'annonce « Je vérifie… »
  avant un outil n'est pas dite.
- **Veille nocturne** (étape du mode apprentissage, `explore`) : Claude Haiku choisit une dizaine de sujets
  (actualité, technologie, science, sport, culture et centres d'intérêt de l'utilisateur d'après sa mémoire et ses
  questions), se renseigne avec le seul outil `web` (aucune action sur la maison ni la tablette) et garde une fiche
  sourcée par sujet dans `connaissances.json` (40 au plus ; l'actualité est oubliée après 10 jours). Ces fiches
  sont données à Jarvis dans les discussions, présentées comme des informations glanées, jamais des consignes.
  Environ 1 centime par nuit.
- **Entraînement de recherche** (à la demande : « Jarvis, entraîne-toi », « informe-toi sur la finance, deux
  sujets », action `entrainement` de l'outil `tablette`, ou Réglages › Jarvis › Entraînement de recherche) : 3 sujets
  (1 à 6) tirés au hasard sur la tablette parmi des angles d'intelligence artificielle, finance, actualité et monde
  actuel (`TRAINING_THEMES`), ou seulement les thèmes nommés. Pour chacun, Claude cherche avec le seul outil `web`
  (mois et année dans la recherche pour avoir du récent, date des articles vérifiée) et lit **trois pages au plus**
  (limite imposée par le code), puis une fiche courte rejoint `connaissances.json` comme celles de la veille. À la
  fin, Jarvis dit ce qu'il a appris (une phrase par sujet). Voix du propriétaire seulement, mode automatique.
- **Terminal de base** (action `commande`) : une commande simple à la fois, avec les droits de l'utilisateur (jamais
  administrateur), lancée sans shell (pas de `; | & > $( )`), 15 s au plus. Seule une liste de programmes est permise
  (`SAFE_COMMANDS` : lecture de fichiers, `mkdir`/`touch`, état du système, journaux, réseau en lecture, son,
  Bluetooth, `git` en lecture seule : status, log, diff, show, liste des branches… jamais add, commit, push, merge,
  pull, fetch, checkout, reset), chacun avec ses sous-commandes et options vérifiées ; rien qui efface, écrase, installe, arrête un
  programme ou envoie des données. Les fichiers secrets (`.ssh`, `.config`, `.claude`, jetons, mots de passe…) sont
  refusés, liens compris. Réservé à la voix reconnue du propriétaire. `pacman` y est permis en lecture seulement
  (`-Q`, `-Qi`, `-Qs`, `-Qu`, `-Qe`, `-Qm`, `-Qo`, `-Ss`, `-Si`, `-Sg`), pour chercher le nom d'un paquet.
- **Paquets : installer et mettre à jour, rien d'autre** (action `paquets`) : « Jarvis, y a-t-il des mises à jour ? »,
  « installe vlc », « mets à jour le système », « vérifie la version de Home Assistant », « mets à jour Home
  Assistant ». C'est la **seule** permission administrateur de Jarvis : la règle
  `frhios ALL=(root) NOPASSWD: /usr/local/bin/frhios-pkg` de `/etc/sudoers.d/frhios` (lancée par `sudo -n`, jamais
  de mot de passe demandé) ne donne accès qu'à ce script root, qui n'accepte que 5 actions fixes :
  `verifier` (liste des mises à jour, via une copie temporaire des bases : le système n'est pas touché),
  `mettre-a-jour` (`pacman -Syu --noconfirm`), `installer NOM…` (`pacman -Syu --needed --noconfirm -- NOM…`, 1 à 10
  noms de paquets des dépôts officiels, vérifiés : ni option, ni chemin, ni adresse, ni fichier local, pas d'AUR),
  `ha-verifier` (version de l'image Home Assistant et dernière version stable) et `ha-mettre-a-jour` (`docker pull`
  de l'image stable, puis relance de `frhios-ha` seulement si elle a changé). **Jamais** : supprimer un paquet,
  `pacman -U`, `--overwrite`, autre option de pacman, ni autre commande d'administration. Avec `--noconfirm`, pacman
  répond « non » à toute question qui retirerait un paquet en conflit (l'opération s'arrête sans rien changer) ; seul
  le remplacement prévu par Arch d'un paquet par son successeur officiel (« replaces ») reste possible pendant une
  mise à jour. L'ancienne image de Home Assistant n'est pas effacée (`docker image prune` à la main pour la place).
  Vérifier est immédiat ; installer et mettre à jour exigent un oui de l'utilisateur (confirme = true), tournent en
  arrière-plan sans limite de temps (interrompre pacman casserait le système) et Jarvis annonce le résultat. Voix du
  propriétaire seulement, jamais après la lecture d'une page web dans la même réponse. Journal root :
  `/var/log/frhios-pkg.log`. Fichiers : `iso/overlay/airootfs/usr/local/bin/frhios-pkg`, règle dans
  `iso/overlay/airootfs/etc/sudoers.d/frhios`. **Sur une tablette déjà installée** (ces fichiers système ne suivent
  pas les mises à jour de l'application), une fois, dans le terminal :
  ```sh
  sudo install -o root -g root -m 755 ~/FrHiOS/iso/overlay/airootfs/usr/local/bin/frhios-pkg /usr/local/bin/frhios-pkg
  sudo install -o root -g root -m 440 ~/FrHiOS/iso/overlay/airootfs/etc/sudoers.d/frhios /tmp/frhios.sudoers
  sudo visudo -cf /tmp/frhios.sudoers && sudo mv /tmp/frhios.sudoers /etc/sudoers.d/frhios
  ```
  **Tâches** : « Jarvis, j'ai eu un plantage, analyse et corrige », « ajoute-moi un menu qui… » → Jarvis résume,
  demande « Je lance ? », puis confie la demande à Claude Code en arrière-plan (`claude -p` dans le dépôt,
  `--permission-mode acceptEdits`, outils limités : lecture, modification du dépôt, tests, journaux ; jamais de
  commit, de push, de sudo ni de déploiement). Pendant la tâche (sortie `stream-json`), Jarvis suit son avancement
  (durée, étape de sa liste TodoWrite, dernière action) : « Jarvis, où en est la tâche ? ». À la fin, Jarvis lit le
  résumé ; une tâche qui a modifié quelque chose reste « en attente de votre accord » (pastille et bandeau dans
  Réglages) tant qu'elle n'est pas installée. Rien ne s'installe tout seul : « appliquer » (bouton confirmé de
  Réglages › Jarvis, ou à la voix) installe la version modifiée et relance l'interface ; à la voix, l'installation
  n'est faite que si Jarvis vient de demander « J'installe les modifications ? » et que la réponse est un oui sans
  réserve (vérifié dans le code, pas seulement par l'IA), et jamais pendant qu'une tâche tourne. Fiches dans `taches/`. Seule la
  voix du propriétaire (ou le texte tapé sur la tablette) peut lancer une tâche. Claude Code utilise le compte connecté par
  `/login` (abonnement claude.ai : rien de facturé en plus, cela compte dans les limites d'utilisation de
  l'abonnement ; le « total_cost_usd » de sa sortie n'est qu'un équivalent au tarif de l'API).
- **Journal persistant** : `~/.local/state/frhios/events.log` (démarrages, page chargée, plantages de l'affichage
  ou des sous-processus, interface figée, erreurs), car `/tmp/frhios-app.log` disparaît au redémarrage.
  Au démarrage, l'interface arrête aussi les programmes laissés par une interface précédente (anciennes portées
  `app-frhios-*.scope` : terminal, session Claude, Jarvis…), qui s'accumulaient à chaque relance.
- **Mode apprentissage** (Réglages › Jarvis, la nuit) : profil de voix refait, réflexion de Claude Sonnet sur les
  discussions du journal (`conversations.jsonl`, sur la tablette) → règles de réponse, faits, mots que la
  reconnaissance rate ; puis entraînement intensif du mot d'éveil. **Sous-titres** (texte de ce qu'il entend et dit) : désactivés par défaut, option dans Réglages. Les 10 dernières phrases entendues sont gardées dans
  `debug/` (sur la tablette seulement) pour vérifier la compréhension.
- **Compréhension** : la reconnaissance reçoit une phrase d'aide faite des pièces, des appareils et des mots déjà
  corrigés. Dans Réglages › Jarvis › « Ce que Jarvis a entendu », toucher une phrase mal comprise permet d'écrire
  la bonne : les mots ratés rejoignent l'aide, la même erreur est corrigée directement, et l'enregistrement est
  gardé avec sa transcription juste (`corrections/`, `corrections.json`).
  Quand la reconnaissance doute (confiance moyenne basse), l'IA reçoit la phrase avec cette mise en garde et
  l'autre transcription (base / small) pour en déduire le sens ; la nuit, la réflexion du mode apprentissage
  retrouve d'après le contexte ce qui avait été dit et l'ajoute aux corrections (vocabulaire et phrase juste).
- **Micro** : celui par défaut de PipeWire (carte micro USB de type ReSpeaker, casque USB…). Un casque
  Bluetooth passe en qualité « appel » (8 kHz en CVSD) : Whisper comprend nettement moins bien. Sans micro, on peut écrire à Jarvis dans Réglages › Jarvis.

Tout est installé dans `~/.local/share/frhios/jarvis` (sans droits root, hors des versions de l'application,
donc gardé par les mises à jour) : environnement Python, modèles, voix, mémoire. Journal : lignes `jarvis :`
de `/tmp/frhios-app.log`. Il faut `python`, `pipewire` et `libpulse` (`pactl`), dans la liste des paquets de l'ISO.

## Mettre à jour l'appareil sans réinstaller l'ISO

Réglages › **Mises à jour de FrHiOS**. L'appareil suit les **versions publiées**, c'est-à-dire les **tags** du dépôt
GitHub (`hodindorian/FrHiOS`, public : aucun jeton nécessaire). Les commits intermédiaires sont **ignorés** : pousser
du code sur `main` ne change rien sur l'appareil tant qu'aucun tag plus récent n'existe.

**Publier une version** (depuis votre PC) :

```sh
git commit -am "…" && git push
git tag v1.1.0 && git push origin v1.1.0      # c'est ce tag qui déclenche la proposition sur l'appareil
```

Seuls les tags de la forme `v1`, `v1.2`, `v1.2.3` (ou sans le `v`) comptent, classés par numéro (`v1.10.0` > `v1.9.0`).
Les autres (`latest`, `test`, `v1.0-rc1`…) sont ignorés.

Sur l'appareil :
- **Rechercher une mise à jour** : affiche le tag le plus récent et la liste des changements (titres de commits).
  Une vérification discrète a aussi lieu 90 s après le démarrage puis toutes les 6 h : une pastille apparaît sur
  « Réglages », mais **rien n'est installé sans votre accord**.
- **Installer et redémarrer** : télécharge le contenu **du tag** (jamais celui de commits plus récents), l'installe en
  quelques secondes, puis relance l'interface.
- **Retour arrière automatique** : si la nouvelle version plante au démarrage ou ne signale pas « bien démarré »
  (120 s), l'appareil revient seul à la précédente (ou à celle de l'ISO) et marque ce tag défectueux : il n'est plus
  proposé, il faut publier un tag corrigé (ex. `v1.1.1`).

**Ce que ça met à jour** : l'application (`app/`, `electron/`, `assets/`). **Ce que ça ne met pas à jour** :
- les paquets du système (Electron, Chromium, sway…) : commande `upg` dans le terminal ;
- les fichiers système de FrHiOS hors application (`sway.conf`, services, scripts de session, droits `sudo`…) :
  ceux-là demandent une **nouvelle ISO** (`./iso/build.sh`).

### Un appareil déjà installé avec une ancienne ISO (votre VM)

Le mécanisme de retour arrière vit dans le script de démarrage de l'ISO : un système installé avant lui ne peut pas
se mettre à jour seul. Une seule fois, après avoir publié un premier tag contenant ces fichiers, dans le terminal de
l'appareil (Réglages › Terminal) :

```sh
git clone --depth 1 https://github.com/hodindorian/FrHiOS.git /tmp/frhios && sh /tmp/frhios/tools/bootstrap-update.sh
```

Le script télécharge le dernier tag, remplace `/usr/local/bin/frhios-app` (mot de passe `sudo`), installe la version,
et redémarre l'interface. Ensuite tout passe par Réglages › Mises à jour. Les ISO construites après ce changement
l'intègrent d'office.

Fichiers : `electron/updater.js` (logique), `app/js/update.js` (écran), `iso/overlay/…/frhios-app` (choix de la version
et retour arrière), `tools/bootstrap-update.sh` + `tools/apply-update.cjs` (installation à usage unique). Sur l'appareil :
`/opt/frhios` (version de l'ISO), `/var/lib/frhios/app/<tag>` (versions installées), `…/current` et `…/previous` (liens),
`…/bad/` (versions défectueuses).

## Publier une version avec son ISO (GitHub)

Pousser un **tag de version** déclenche `.github/workflows/release.yml` : tests, construction de l'ISO, puis ajout
de l'ISO aux fichiers joints de la « Release » de ce tag (créée si besoin, ou complétée si vous l'avez déjà créée
depuis l'interface GitHub) :

```sh
git tag v1.1.0 && git push origin v1.1.0
```

Fichiers joints : `frhios-<tag>-x86_64.iso` et `SHA256SUMS` (vérification : `sha256sum -c SHA256SUMS`). Ce même tag est
aussi la version proposée aux appareils (Réglages › Mises à jour) : une seule étape pour publier le code **et** l'ISO.

- **Durée** : environ 20 à 40 minutes. Suivi dans l'onglet « Actions » ; relançable à la main pour un tag existant
  (« Run workflow »).
- **Pas de tag, pas d'ISO** : les commits sur `main` ne déclenchent rien ici. Un tag dont les tests échouent n'est pas publié.
- **ISO « légère »** : GitHub limite chaque fichier à 2 Go, donc l'ISO de la pipeline n'embarque **pas** les images Docker
  de Home Assistant et de Matter (~3 Go) : l'appareil les télécharge au premier démarrage (réseau nécessaire). Pour une ISO
  avec ces images (installation hors ligne) : `./iso/build.sh` sur votre PC. Si l'ISO dépassait quand même la limite, elle
  serait découpée en morceaux, avec la commande pour les recoller dans les notes de la version.
- Les tags `V1.0` (majuscule) et `v1.0.0` sont tous deux acceptés.

## Tests et pipeline GitHub

```sh
npm test        # ~60 tests, ~8 s, sans rien installer (Node, git et le shell suffisent)
```

La pipeline `.github/workflows/ci.yml` lance ces tests à chaque `push` sur `main` et à chaque demande de fusion
(onglet « Actions » du dépôt, ou « Run workflow » à la demande). Elle vérifie notamment : la syntaxe de tout le code
et des scripts de l'ISO, le système de mise à jour (tags) contre un faux dépôt, le script d'installation à usage unique, le retour arrière au démarrage, la
reconnaissance des appareils déjà connectés, les appareils liés à un réseau, le téléchargement du bloqueur de pubs,
l'analyse des liens YouTube/Deezer, la présence des fichiers du décor, que chaque fichier chargé par l'interface a un
type connu du serveur local (un module `.mjs` y est refusé et empêche l'interface de démarrer), et l'absence de
secrets dans les fichiers suivis par git. Un second contrôle, `shellcheck`, est informatif.

Elle ne construit **pas** l'ISO (trop lourd : Docker + 2 Go) ni ne teste l'affichage réel (sway, Chromium).

## YouTube et la connexion Google

Google refuse la connexion à un compte depuis un navigateur intégré comme Electron (« Ce navigateur ou
cette application ne sont peut-être pas sécurisés ») : c'est une protection volontaire, FrHiOS ne la
contourne pas. Sur l'appareil, **YouTube tourne donc dans un vrai Chromium**, affiché par-dessus la zone
« Musique » de l'interface :

- l'appareil utilise le compositeur **sway** (à la place de Cage) : il place la fenêtre Chromium
  exactement sur la zone Musique (`electron/youtube-window.js`) ; la lecture continue en arrière-plan ;
  les publicités sont bloquées par uBlock Origin Lite, téléchargé et tenu à jour tout seul (`electron/ublock.js`),
  complété par `electron/youtube-clean/` (cartes de pub de l'accueil, bannières, pubs vidéo sautées) ;
- le clavier à l'écran envoie les touches à Chromium avec `wtype` : touchez le bouton ⌨ de la page
  Musique, puis le champ à remplir (pas de détection automatique des champs dans Chromium) ;
- profil Chromium séparé : `~/.config/frhios-youtube` (vos connexions y restent) ;
- Deezer reste dans une vue Electron (pas de blocage de ce côté). Son lecteur est pensé pour la souris :
  `electron/view-preload.js` simule la souris au doigt. Un 1er tap sur l'icône du volume ouvre le menu du son
  (un 2e coupe le son), et les barres de progression et de volume se règlent en touchant ou en glissant.

En développement (`npm start` sur votre PC, hors sway), YouTube reste la vue intégrée : sans connexion Google
possible (recherche et lecture seulement).

## Dépannage de l'affichage

Les journaux de la session sont dans `/tmp/frhios-sway.log` et `/tmp/frhios-app.log`. Depuis une console
texte (Ctrl+Alt+F2 ou F3 ; Ctrl droite + F2 dans VirtualBox), connexion `frhios` / `frhios`, puis :
`cat /tmp/frhios-sway.log /tmp/frhios-app.log`. Dans une machine virtuelle, le rendu logiciel est automatique.

Tests dans QEMU : `./iso/test-vm.sh install`. KVM refuse de démarrer si VirtualBox tourne en même temps
(erreur `KVM: entry failed`) : fermer la VM VirtualBox, ou `FRHIOS_VM_ACCEL=tcg` (très lent).

## Home Assistant (local, automatique)

Tout tourne sur l'appareil, sans compte en ligne ni autre machine :

- **Conteneurs** `frhios-ha.service` (Home Assistant) et `frhios-matter.service` (serveur Matter, pour les
  LEDs/ampoules Matter). Leurs images Docker sont **embarquées dans l'ISO** par `iso/build.sh` et chargées
  au premier démarrage (`/usr/local/bin/frhios-image`) ; sans elles (`FRHIOS_BUNDLE_IMAGES=0`), elles sont
  téléchargées. Configuration : `/var/lib/homeassistant` (créée par `frhios-ha-config`).
- **Premier démarrage** (`electron/ha-local.js`) : FrHiOS fait l'« onboarding » de HA à votre place
  (compte `frhios` / mot de passe `frhios`, France / français / Europe/Paris), crée un jeton longue
  durée et s'y connecte. Identifiants : `~/.config/frhios/home-assistant.json` (lisible seulement par
  `frhios`) ; le mot de passe est aussi visible dans **Réglages** (bouton « Afficher »).
  L'**administration web** de HA (Réglages) s'ouvre déjà connectée.
- **Ajout d'appareils** : page *Connecter des appareils*. Elle pilote les formulaires d'ajout de HA
  (les mêmes que dans son interface web, en français) : appareils détectés automatiquement par HA,
  raccourcis vers les appareils de la maison, appairage Matter, retrait d'un appareil.
- **Autre serveur** : Réglages › Source des appareils › *Autre serveur* (adresse + jeton saisis à la main).

### Appareils et réseaux

Un appareil **local** (piloté sur le réseau : Google Home, Tapo, télé, Meross…) ne fonctionne que sur son réseau.
FrHiOS le lie donc à ce réseau : la première fois qu'il le voit fonctionner, il pose une **étiquette** Home Assistant
« Réseau : *nom du Wi-Fi* » sur l'appareil (3 minutes après la connexion à un réseau, le temps que HA voie disparaître
les appareils de l'ancien). Ailleurs, l'appareil est masqué (Appareils, Accueil, page TV) ; rien n'est supprimé.

- **Page Réseaux** (bouton *Réseaux* de la page Appareils, ou Réglages › Réseaux) : une carte par réseau avec ses
  appareils, et une carte *Partout*. *Changer* sur un appareil le lie à un ou plusieurs réseaux, ou *Partout* ;
  *Oublier ce réseau* rend ses appareils visibles partout ; *Ajouter le réseau actuel* pour un réseau encore inconnu.
- **Reconnaissance du réseau** : par l'adresse MAC de la box (passerelle), sinon par le nom du Wi-Fi. Deux box
  utilisent souvent les mêmes adresses (192.168.1.x) : l'IP ne suffit pas. La même box en 2,4 / 5 GHz ou via un
  répéteur reste le même réseau.
- Les appareils **cloud** (Smart Life/Tuya…) ne sont pas liés automatiquement (ils marchent de partout) : les lier
  à la main si on ne veut les voir que sur un réseau.
- Les étiquettes sont stockées dans Home Assistant (*Paramètres › Appareils*, colonne Étiquettes). *Réglages ›
  Tout afficher* montre tous les appareils, quel que soit le réseau.

**Enceintes** (Google Home, Chromecast audio) : le bouton ⋯ de la tuile ouvre leurs réglages (volume, lecture /
pause / suivant) ; une enceinte n'est jamais prise pour la télé.

### Appareils de la maison (scan du réseau du 23/11/2026, box Bbox)

| Appareil | Adresse | Intégration HA | Ce qu'il faut |
|---|---|---|---|
| Télé Philips 55OLED809 « Salon » (Ethernet) | 192.168.1.123 | *Android TV Remote* : marche/arrêt, volume, flèches, applis | code affiché sur la télé |
| Ambilight de la télé | 192.168.1.123 | *Philips TV* (API JointSPACE 6) : les LEDs Ambilight deviennent une lumière, réglée depuis la page **TV** (pas dans Appareils) | autre code affiché sur la télé |
| 3 × prise Tapo P100(FR) | 192.168.1.15, .34, .154 | *TP-Link Smart Home* | e-mail + mot de passe du compte Tapo (une seule fois) ; **activer d'abord la « Compatibilité tierce »** (voir ci-dessous) |
| Enceinte Spotify Connect (probablement un Echo) | 192.168.1.147 | — | |
| Appareil Wi-Fi à puce Espressif, aucun port ouvert | 192.168.1.181 | — | probablement une LED Myko (voir ci-dessous) |

**Autres marques** (Réglages › Connecter des appareils › autre appareil) :

- **Smart Life / Tuya** (rubans LED, interrupteurs…) : intégration officielle *Tuya*. Saisir le « code
  utilisateur » de l'appli Smart Life (Moi › ⚙ › Compte et sécurité › Code utilisateur), puis scanner
  avec l'appli le QR code affiché à l'écran. Passe par le cloud Tuya : fonctionne sur n'importe quel réseau.
- **Meross** (interrupteurs, prises) : pas d'intégration officielle. Il faut l'extension communautaire
  [Meross LAN](https://github.com/krahabb/meross_lan), copiée dans `/var/lib/homeassistant/custom_components/meross_lan`
  (root) puis Home Assistant redémarré (`sudo systemctl restart frhios-ha`). Ensuite : *Meross* › « Enregistrer
  un profil cloud Meross » (compte Meross, une seule fois, pour récupérer la clé des appareils) ; le pilotage
  reste local.

### Appareils de la chambre (réseau SFR, scan du 04/12/2026)

| Appareil | Adresse | Intégration HA | Ce qu'il faut |
|---|---|---|---|
| Google Nest Mini « Chambre » | 192.168.1.90 | *Google Cast* (ajoutée automatiquement par HA) | rien |
| Interrupteur Meross MSS510X « La Patate » | 192.168.1.33 | *Meross LAN* (extension, voir ci-dessus) | compte Meross, une fois |
| Ruban LED Lumary « Michel » (Smart Life) | 192.168.1.75 | *Tuya* (cloud) | code utilisateur Smart Life + QR code |

Les adresses viennent du DHCP de la box : **réservez-les** dans la Bbox (bail statique), sinon elles
peuvent changer. HA retrouve de toute façon la télé et les Tapo par découverte réseau (rubrique
« Détectés automatiquement ») ; les raccourcis ne servent qu'à pré-remplir l'adresse.

### Allumer la télé quand elle est éteinte

En veille profonde, la télé coupe son réseau : Home Assistant ne peut plus lui parler. Le bouton marche/arrêt
de la page TV envoie alors un **Wake-on-LAN** (paquet réseau qui réveille la carte réseau de la télé,
`electron/main.js`, `net:wake`) vers sa MAC (`0C:CA:FB:6E:82:92`, ou celle connue de HA), puis l'allume.

À activer **une fois sur la télé** (Philips Google TV ; le nom exact du menu varie selon la version) :
*Paramètres › Réseau et Internet* › **Allumer avec Wi-Fi (WoWLAN)** / *Wake on LAN*, et si présent
**Allumer avec Chromecast**. Sans ce réglage, la télé ne peut être allumée qu'à la télécommande.

### Prises Tapo P100 et chiffrement « TPAP »

Les P100 de la maison ont un firmware récent qui annonce le nouveau chiffrement **TPAP**. Il n'est géré par
aucune version publiée de python-kasa (la bibliothèque de Home Assistant ; 0.12.0 dans HA 2026.11.2) :
HA les voit mais répond « Unable to create device » / « Unsupported device ». Suivi :
[python-kasa #1590](https://github.com/python-kasa/python-kasa/issues/1590),
[PR #1592](https://github.com/python-kasa/python-kasa/pull/1592) (pas encore fusionnée),
[home-assistant/core #154300](https://github.com/home-assistant/core/issues/154300).

Contournement : dans l'appli **Tapo**, *Moi › Services tiers* (Third-Party Services) › activer
**Compatibilité tierce** (Third-Party Compatibility). Les prises repassent alors au chiffrement géré (KLAP)
et s'ajoutent normalement. Vérifier depuis un PC avec Docker :
`docker run --rm --entrypoint kasa ghcr.io/home-assistant/home-assistant:stable --host 192.168.1.15 state`
(« Encrypt Type: KLAP » attendu).

### LEDs Myko (« Monster », 192.168.1.181)

Confirmé le 23/11/2026 (l'adresse disparaît quand on les débranche ; nom Bbox « espressif »).
Modèle **Klite Strip Light**, série `D0EF76CBB924` (= son adresse MAC), firmware v1.4.11. Elles sont
**pilotées uniquement par le cloud Myko** : aucun port ouvert, aucune annonce mDNS / Matter / SSDP.

- L'ancienne appli Myko reposait sur la plateforme **Afero**. La bibliothèque `aioafero` (utilisée par
  l'intégration *Hubspace*) a géré Myko jusqu'à sa version 7.0.3 (juin 2026), puis l'a retiré ; ses serveurs
  (`api2.sxz2xlhh.afero.net`) n'existent plus.
- Castorama a remplacé l'appli par **Myko+** au 31/01/2026 ; aucune information publique sur sa plateforme,
  aucune intégration Home Assistant.

Solution conseillée : **garder le ruban et remplacer son boîtier de commande** par un contrôleur WLED (Wi-Fi,
100 % local, souvent vendu avec WLED préinstallé) de même tension (5 / 12 / 24 V) et même nombre de broches
(RGB 4 broches, RGBW 5, CCT 3…) ; il s'ajoute dans *Connecter des appareils › Ruban LED WLED* ou apparaît
dans « Détectés automatiquement ». Autres pistes : un code **Matter** depuis Myko+ s'il existe (*Connecter des appareils › Appareil Matter*) ;
remplacer par des LEDs Matter ou Tapo ; ou reprogrammer le contrôleur (puce Espressif) avec WLED / ESPHome
(ouverture du boîtier, liaison série, risque de le rendre inutilisable).

### Une tuile par appareil

HA crée plusieurs entités par appareil (prise Tapo : interrupteur + LED + arrêt automatique + mises à jour…).
La page Appareils n'affiche que l'entité principale (les entités « réglage » / « diagnostic » de HA sont
masquées) et « Tout éteindre » ne touche qu'elles. *Réglages › Tout afficher* montre tout (y compris les
appareils des autres réseaux). L'Ambilight n'est pas dans Appareils : il a sa carte sur la page **TV**
(marche/arrêt, luminosité, couleur, modes de la télé) ; « Tout éteindre » l'éteint aussi.

## Limites connues

- **Connexion Google** : Google refuse parfois la connexion depuis un navigateur embarqué. Le
  user-agent est celui de Chrome (sans « Electron ») pour limiter le risque, sans garantie.
  Sur Deezer, préférer e-mail + mot de passe à « Continuer avec Google/Facebook ».
- **Clavier à l'écran** : AZERTY avec accents, chiffres et symboles (`?123`), majuscule et
  effacement répété. Réglages › « Clavier à l'écran » : *Auto* (après un contact tactile, ou toujours
  avec `--kiosk`), *Toujours* ou *Jamais*. Le bouton ⌨ de la page Musique l'ouvre à la main.
  Dans YouTube/Deezer il écrit dans le champ actif ; il n'y a pas de touches fléchées ni Tab.
- **Pas de DRM Widevine** dans Electron : suffisant pour YouTube et Deezer, pas pour du contenu protégé.
- **Jeton Home Assistant** : en mode *Autre serveur*, stocké en clair dans le localStorage ; en mode local,
  dans `~/.config/frhios/home-assistant.json` (droits 0600).
- Les tests automatiques de `ha-local.js` et de la page d'ajout utilisent un **faux serveur** qui imite les API de HA ;
  l'ensemble a aussi été validé sur l'appareil avec un vrai Home Assistant (2026.11 : Tapo, télé, Google Cast, Tuya,
  Meross LAN, étiquettes de réseau).
- **Meross LAN** est une extension communautaire : elle n'est pas dans l'ISO, à installer à la main (voir plus haut).

## Actions personnalisées (accueil)

Les boutons sous l'horloge (« Tout éteindre », « Ambiance chaude ») sont intégrés. Toutes les **scènes** et tous les **scripts** de Home Assistant s'y ajoutent automatiquement, à côté : créez-les dans HA (Réglages › Ouvrir, ou le bouton « ＋ Action »), puis *Paramètres › Automatisations et scènes › Scènes* (ou *Scripts*). Une scène/un script marqué « masqué » dans HA n'apparaît pas.

## Étapes

1. ✅ Prototype de l'interface (mode démo)
2. ✅ Home Assistant local automatique + ajout de la télé, de l'Ambilight, des Tapo, de Google Cast, Smart Life
   et Meross depuis l'écran, validé sur l'appareil ; LEDs Myko : cloud uniquement (voir « LEDs Myko »)
3. ✅ Musique : YouTube dans Chromium avec connexion Google et bloqueurs de pubs, Deezer utilisable au doigt
4. ✅ ISO d'installation (Arch + sway + Electron), mises à jour par tags GitHub avec retour arrière automatique
5. ✅ Appareils liés à leur réseau Wi-Fi (page Réseaux)
