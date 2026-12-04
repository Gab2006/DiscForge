# DiscForge — MP3 & CD Studio

Applicazione desktop per cercare qualsiasi canzone per titolo/artista (o link YouTube), scaricarla in **MP3 CBR (fino a 320 kbps, 44.1 kHz)** con metadati completi **ID3v2.3 + ID3v1** e copertina album incorporata, e organizzare tracce pronte per essere masterizzate su CD.

## Avvio rapido

Fai doppio clic su **`Avvia DiscForge.bat`**.

Oppure da terminale nella cartella del progetto:

```powershell
.\.venv\Scripts\python.exe desktop.py
```

## Funzionalità principali

- **Ricerca Smart (Catalogo Ufficiale + YouTube + Apple Music)**: digita titolo e artista oppure incolla un link YouTube o Apple Music (brano, album o playlist pubblica).
- **Metadati ID3v2.3 + ID3v1**: titolo, artista, album, artista album, numero traccia, disco, anno, genere, commento e copertina JPEG baseline (<= 500×500 px) ottimizzati per autoradio e lettori CD MP3.
- **Coda di download multipla**: seleziona più brani e scaricali in coda con avanzamento in tempo reale, velocità, ETA e annullamento/riavvio.
- **Progetto CD**: riordina le tracce (01, 02, ...), controlla lo spazio usato su CD da 700 MB / 80 minuti, importa MP3 dal PC, sincronizza i tag/nomi file ed esporta una cartella CD completa con `TRACKLIST.txt` e `playlist.m3u`.
- **Libreria & Tag Editor**: riproduci in anteprima i file MP3 scaricati o modifica i tag ID3 di qualsiasi file `.mp3` locale.

