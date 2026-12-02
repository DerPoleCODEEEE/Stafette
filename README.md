# Stafette

Strategiespiel für zwei Personen auf einem 8×8-Brett: Hol das Relikt von der gegnerischen Grundlinie und bring es nach Hause. Ketten, Stafetten und Kessel entscheiden.

- **Online** mit Freunden über einen 5-stelligen Raum-Code oder Einladungslink
- **Gegen den Bot** (Leicht bis Meister)
- **Lokal** zu zweit an einem Gerät
- Bedenkzeit wählbar (Bullet bis Lang oder ohne Uhr), Regelbuch, Partien-Archiv, Analyse mit Genauigkeit

Das ganze Spiel steckt in `index.html`. Bot, lokales Spiel und Regelbuch laufen auch offline durch einfaches Öffnen der Datei. Für Online-Partien braucht es den kleinen Server (`server.js`).

## Lokal starten

Du brauchst [Node.js](https://nodejs.org) ab Version 18.

```bash
npm install
npm start
```

Dann im Browser `http://localhost:3000` öffnen. Zum Ausprobieren gehen zwei Tabs: Jeder Tab ist ein eigener Spieler.

## Auf Render veröffentlichen (kostenlos)

1. Diesen Ordner als Repository auf GitHub hochladen.
2. Auf [render.com](https://render.com) anmelden und **New → Blueprint** wählen, dann das Repo auswählen. Render liest `render.yaml` und richtet alles ein.
   Alternativ geht es auch manuell: **New → Web Service**, Repo wählen, Build `npm install`, Start `npm start`, Instance Type *Free*.
3. Nach dem Build bekommst du eine Adresse wie `https://stafette.onrender.com`. Diese Adresse an Freunde schicken, fertig.

**Hinweis zum Gratis-Tarif:** Render legt den Server nach 15 Minuten ohne Besucher schlafen. Der erste Aufruf danach dauert bis zu etwa einer Minute. Solange ein Raum offen ist, schickt das Spiel alle 4 Minuten eine kleine Anfrage, damit der Server dabei nicht einschläft. Bei einem Neustart des Servers (z. B. nach einem Update) gehen offene Räume verloren.

## So spielt ihr online

1. Im Tab **Spielen** Namen eintragen, Bedenkzeit wählen, **Online** und **Raum erstellen**.
2. **Link kopieren** und an deinen Freund schicken. Er öffnet den Link und ist direkt im Raum. Alternativ gibt er den Code bei **Beitreten** ein.
3. Während der Partie: **Remis** anbieten oder **Aufgeben** (zweimal klicken). Danach ist eine **Revanche** mit getauschten Farben möglich.

Wer die Verbindung verliert, hat 60 Sekunden, um zurückzukommen (Seite einfach neu laden). Danach ist die Partie verloren.

## Dateien

| Datei | Inhalt |
|---|---|
| `index.html` | Das komplette Spiel: Regeln, Engine, Oberfläche, Klänge |
| `server.js` | Räume, Uhren und Zugprüfung. Liest die Regeln direkt aus `index.html` |
| `render.yaml` | Einrichtung für Render |
| `test/server-test.js` | Server-Test mit zwei simulierten Spielern |
| `analyse/` | Auswertungen zum Balancing |
