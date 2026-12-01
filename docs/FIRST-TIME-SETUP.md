# First-time setup (Windows)

This walks you through getting InterviewMe onto a Windows 10 or 11 PC and ready for your first call. Plan on about ten minutes. Most of that is waiting for downloads.

When you're done, InterviewMe will be in your Start menu and on your desktop like any other app.

## 1. Install Node.js and Git

InterviewMe is built on your machine from the source code, so you need two free tools first. If you already have them, skip ahead.

- **Node.js**: download the LTS version from [nodejs.org](https://nodejs.org) and run the installer with the default options. You need version 22.12 or newer.
- **Git for Windows**: download it from [git-scm.com](https://git-scm.com/download/win) and run the installer with the default options.

To check both are installed, open **PowerShell** (search for it in the Start menu) and run:

```powershell
node --version
git --version
```

Each command should print a version number. If either says it isn't recognized, close PowerShell, open it again and retry. New installs only show up in fresh windows.

## 2. Download InterviewMe

In PowerShell:

```powershell
cd $env:USERPROFILE
git clone https://github.com/s-rakim/interview-me.git
cd interview-me
```

This creates an `interview-me` folder in your user folder (for example `C:\Users\you\interview-me`).

The repository is private, so the first time you clone it Git opens a GitHub sign-in window. Sign in with an account that has access. If you're setting it up for someone else, add them as a collaborator first under the repository's **Settings → Collaborators** on GitHub.

Put it somewhere on its own. Don't clone it inside a folder that is already a git repository, such as `.OpenCluely`.

## 3. Run the setup script

Still in the `interview-me` folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Install
```

If you used OpenCluely before and want to reuse its Gemini key, add `-ImportOpenCluely` to the end of that line.

The script:

1. checks your Node.js version,
2. downloads everything the app needs,
3. runs a quick self-test (screen capture, an AI answer and a transcription),
4. builds the installer and installs InterviewMe for your Windows account (no administrator rights needed),
5. opens the app.

The first run takes three to five minutes. If the self-test reports that there is no API key, that's expected on a brand-new setup; you'll add one in the next step.

### About the Windows security warning

The installer isn't code-signed, because signing certificates cost money. When the setup script builds and installs the app on your own PC, Windows normally doesn't complain.

If you copy the installer (`dist\InterviewMe-Setup-1.0.0.exe`) to another computer or download it from the internet, Windows may show **"Windows protected your PC"**. Click **More info**, then **Run anyway**.

## 4. First launch

You'll see two things: a small bar at the top of your screen (the overlay) and the InterviewMe Home window. Work through the Home window from top to bottom.

### Add an AI key

Go to **AI models**. Gemini is the recommended starting point: it is fast and cheap, and the same key also handles transcription.

1. Click **Get a key** next to Gemini (it opens [Google AI Studio](https://aistudio.google.com/app/apikey)), sign in and create a key.
2. Paste it into the **API key** box and click **Save**.
3. Click **Test connection**. You should see something like `gemini-3.5-flash-lite replied "ready"`.

Keys are encrypted with Windows' own credential protection and only ever sent to the AI provider. Want Claude or OpenAI instead? Pick them on the same page. [MODELS.md](MODELS.md) explains which model suits what.

### Set up audio

Go to **Audio & transcription**.

- **Transcription service**: leave it on **Automatic**. With only a Gemini key it uses Gemini, which writes each sentence about a second after the speaker pauses. For words that appear while people are still talking, add a Deepgram key here.
- **Microphone**: pick your mic from the list and click **Test mic**. The bar should move when you speak.
- **System audio**: keep this on. It is how InterviewMe hears the other people on your call.

Wear headphones if you can. On laptop speakers your mic picks up the call as well; InterviewMe filters most of that out, but headphones give a much cleaner transcript.

If the mic test shows nothing, Windows may be blocking it. On Windows 10, open **Settings → Privacy → Microphone** and turn on **Allow desktop apps to access your microphone**. On Windows 11 it's **Settings → Privacy & security → Microphone → Let desktop apps access your microphone**.

### Tell it about yourself

Go to **Personalize**:

- Pick a **mode**: job interview, coding interview, sales call, meeting or general.
- Paste your background into **Your background**: resume highlights, the role, the company.
- Optionally upload files such as your resume or the job description. PDFs and images are converted to text once and used in every answer.

### Try it

| Do this | Press |
|---|---|
| Ask about whatever is on your screen | **Ctrl+Enter** |
| Start or stop listening to a call | **Ctrl+Shift+L** |
| Show or hide the overlay | **Ctrl+\\** |
| Get a suggested reply to the last question | **Ctrl+Shift+Enter** |

You can change any of these in **Shortcuts**.

## Everyday use

- **Opening it:** Start menu → **InterviewMe**, or the desktop shortcut.
- **Closing the Home window** doesn't quit the app; it keeps running in the system tray (bottom-right, next to the clock). Right-click the tray icon to show the overlay, start listening or quit.
- **Start with Windows:** turn on **General → Launch at login**. InterviewMe then starts quietly when you sign in, with just the overlay and tray icon.
- **Your notes:** every listening session is saved with a transcript and meeting notes under **Sessions**. You can ask questions across all of them.

## Updating

When there is a new version on GitHub:

```powershell
cd $env:USERPROFILE\interview-me
git pull
powershell -ExecutionPolicy Bypass -File .\setup.ps1 -Install
```

Your keys, settings and sessions are kept.

## Uninstalling

Open Windows **Settings → Apps**, find **InterviewMe** and click **Uninstall**.

Uninstalling leaves your keys, settings and saved sessions in `%APPDATA%\InterviewMe`, in case you reinstall. To remove everything, delete that folder as well (paste `%APPDATA%\InterviewMe` into the File Explorer address bar to find it).

## Troubleshooting

- **"running scripts is disabled on this system"**: run the setup line exactly as written above. The `-ExecutionPolicy Bypass` part allows this one script to run without changing your system settings.
- **"Node ... is too old"**: install the current LTS version from nodejs.org, open a new PowerShell window and run the setup again.
- **No answers appear**: open **AI models** and click **Test connection**. The message tells you whether the key, the model or your connection is the problem.
- **A shortcut does nothing**: another app may already use it. Home shows a warning if a shortcut couldn't be registered; pick a different one in **Shortcuts**.
- **The overlay disappeared**: press **Ctrl+\\**, or right-click the tray icon and choose **Show / hide overlay**.
- **Only "Me" shows up in the transcript**: check that **System audio** is on, and that the call is playing through this computer rather than a phone.
