# Drone – Stimmarbeit

PWA fürs iPhone: Ton singen → stehender Zweiklang (Grundton + Intervall) aus einem granular gedehnten Klaviersample.

**Live:** https://reckm.github.io/pelvisDrone/ – in Safari öffnen → Teilen → „Zum Home-Bildschirm“. Einmal mit Internet öffnen, danach läuft die App offline. Updates: Änderungen pushen und in `sw.js` die `VERSION` erhöhen.

## Starten am Mac

```bash
python3 serve.py
```

Der Server zeigt die Adresse an, z. B. `https://192.168.0.96:8443/`. Mikrofon und Offline-Betrieb brauchen HTTPS, darum erzeugt `serve.py` beim ersten Start eine eigene kleine Zertifizierungsstelle in `.cert/` (nicht weitergeben, `ca.key` bleibt auf dem Mac).

Nur am Mac testen geht auch ohne HTTPS: `python3 -m http.server 8765`, dann `http://localhost:8765`. Auf localhost ist der Service Worker abgeschaltet, damit Änderungen sofort sichtbar sind.

## Einrichten auf dem iPhone (einmalig)

1. iPhone im selben WLAN. In Safari `https://<IP>:8443/ca.crt` öffnen (Warnung „nicht sicher“ wegtippen: Details → Website besuchen) → Profil laden.
2. Einstellungen → Allgemein → VPN und Geräteverwaltung → „Drone Local CA“ → Installieren.
3. Einstellungen → Allgemein → Info → Zertifikatsvertrauenseinstellungen → „Drone Local CA“ einschalten.
4. In Safari `https://<IP>:8443/` öffnen → Teilen → „Zum Home-Bildschirm“.
5. App vom Homescreen einmal öffnen, solange der Mac-Server läuft: Dann ist alles im Cache, und die App läuft danach auch offline.

Ändert sich die IP des Macs, erzeugt `serve.py` automatisch ein neues Serverzertifikat (die CA bleibt gleich). Updates der App kommen beim übernächsten Öffnen an (erst wird im Hintergrund geladen). Wer sie sofort will: in `sw.js` die `VERSION` erhöhen.

Für den Dauerbetrieb ohne Mac ist ein echtes HTTPS-Hosting einfacher (z. B. GitHub Pages oder Netlify): den Ordner hochladen, fertig, keine CA nötig.

## Bedienung

Keine Texte, nur Zeichen:

- **Beim Öffnen** hört die App sofort zu: Grundton singen (~1–2 s halten, ein Ring ums Auge zeigt den Fortschritt), dann startet der Drone.
- **Portal antippen**: Start/Stopp mit Ein-/Ausblenden.
- **Auge oben links**: neuen Grundton singen.
- **Irgendwo hoch/runter wischen**: ganzer Zweiklang einen Halbton hoch/runter.
- **Knoten auf der Spirale antippen**: Intervall wählen, von Prime (1) bis Doppeloktave (2oct). Schreibweise: k = klein, g = gross, tr = Tritonus, oct = Oktave.
- **Oben** stehen beide Töne: das Intervall kursiv oben, der Grundton gross darunter.
- **Im Portal** zeichnen die zwei Töne zusammen eine Lissajous-Figur: einfache Verhältnisse (Oktave, Quinte) ergeben ruhige Schleifen, dissonante unruhige.
- **Drei Punkte oben rechts**: Grundton von Hand wählen, Start-Intervall (fix oder zufällig), Quantisieren, Klang.
- **Rein stimmen** (Schalter): Der obere Ton steht in einem reinen Frequenzverhältnis zum Grundton (Quinte 3:2, grosse Terz 5:4, kleine Terz 6:5 …) statt gleichstufig. Dann schweben die zwei Töne nicht gegeneinander. Oben steht beim Intervall die Abweichung in Cent (z. B. g3 −14).
- **Klang**: *körnig* (Standard) ist der granulare Klavier-Drone, lebendig und flirrend. *ruhig* ist ein stehender Sägezahn durch einen sanften Tiefpass, ohne jede Bewegung, gut zum stabilen Mitsingen. Der Regler *dunkel–hell* stellt den Filter ein: ganz links fast ein Sinus, ganz rechts ein offener Sägezahn. Der Filter folgt der Tonhöhe, jede Lage klingt also gleich hell, und die Lautstärke wird ausgeglichen. Umschalten geht auch während der Ton läuft (weiche Überblendung).
- Unten: Lautstärke. Am Mac: Pfeiltasten und Leertaste.

## Klang austauschen

Die mitgelieferten Samples in `samples/` sind **synthetische Platzhalter** (erzeugt mit `node tools/make_samples.mjs`, ohne Download). Für echtes Klavier zwei Wege:

- **Dateien ersetzen**: eigene WAV/MP3s nach `samples/` legen und `samples/samples.json` anpassen: pro Datei `file`, `midi` (Grundton, z. B. 48 = C3), optional `freq` (exakte Hz), `skip` (Sekunden Anschlag, die übersprungen werden) und `end` (Ende des nutzbaren Ausklangs). Mehrere Samples über die Lagen verteilt vermeiden Verfärbung. Danach in `sw.js` die `VERSION` erhöhen.
- **In der App**: Einstellungen → „Eigenes Sample laden“. Der Grundton wird automatisch erkannt, das Sample wird auf dem Gerät gespeichert. „Standard“ setzt zurück.

Freie Quellen für Klavier-Einzeltöne: z. B. die University of Iowa Electronic Music Studios (Musical Instrument Samples) oder das Salamander Grand Piano (CC-BY).

## Aufbau

| Datei | Inhalt |
|---|---|
| `js/granular.js` | Granular-Engine: Körner 80–150 ms, Hann-Hüllkurve, zufällige Position im Ausklang, Lautheit pro Korn normalisiert, Gleiten bei Tonwechsel |
| `js/steady.js` | Ruhiger Klang: Sägezahn durch zwei Butterworth-Tiefpässe, Grenzfrequenz als Vielfaches des Grundtons, Lautheit ausgeglichen |
| `js/pitch.js` | YIN-Tonhöhenerkennung (Mikrofon und Sample-Grundton) |
| `js/app.js` | Oberfläche (Portal, Spirale, Gesten), Ablauf, Einstellungen (localStorage), Stummschalter, Wake Lock |
| `fonts/` | IM Fell English (SIL Open Font License), lokal für den Offline-Betrieb |
| `sw.js` | Offline-Cache |
| `serve.py` | HTTPS-Server fürs WLAN mit eigener CA |
| `tools/` | Erzeugung von Platzhalter-Samples und Icons |

## Auf dem iPhone zu prüfen

Diese Punkte lassen sich nur am Gerät testen:

- **Stummschalter**: Ab iOS 17 wird `navigator.audioSession.type = 'playback'` gesetzt, ältere iOS nutzen ein stilles `<audio>`-Element. Prüfen, ob der Drone im Lautlos-Modus hörbar ist.
- **Nach dem Singen**: iOS schaltet bei Mikrofonbetrieb manchmal auf den Hörer (leise). Die App stoppt das Mikrofon und setzt danach wieder auf Wiedergabe. Prüfen, ob der Drone danach über den Lautsprecher in normaler Lautstärke kommt.
- **Bildschirm wach**: Die App hält den Bildschirm an, solange sie offen ist (Wake Lock API, wird bei jeder Berührung und nach jeder Freigabe neu angefordert; Fallback mit stummem Video). In der Homescreen-App funktioniert Wake Lock erst ab iOS 18.4 zuverlässig.
