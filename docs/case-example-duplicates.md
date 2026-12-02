# Fallbeispiele: Duplikatanalyse und Bereinigung

Stand: 2026-12-01. Quellen: Google-Sheet `Prüfungsübersicht 2.0`,
Register `Master_TOP_Fallbeispiele` (gid `1589924716`) und der eingecheckte
Snapshot `data/snapshot/Master_TOP_Fallbeispiele.json`.

## Befund

- Quellzeilen im Register: **30**
- Eindeutige Inhalte (normalisiert): **12**
- Exakte Duplikate: **18**
- Duplikatgruppen: **9** (je 3 Kopien)

Der Live-Abgleich des Registers am 2026-12-01 ergab dieselben 30 Zeilen und
dieselben 12 eindeutigen Inhalte wie der Snapshot.

Die 30 Zeilen enthalten 9 Fallbeispiele dreifach. Zusätzlich gibt es drei
Zeilen mit dem Titel „13-Jähriger begeht Diebstahl“, die **keine** exakten
Duplikate sind: Sie unterscheiden sich in Musterantwort und/oder Rechtslehre.
Alle drei bleiben erhalten.

## Erkennung

Verglichen werden alle Inhaltsfelder:

`category`, `scenario`, `perfectAnswer`, `legalBasis`, `difficulty`,
`cluster`, `followUp1`, `answer1`, `followUp2`, `answer2`

Nicht verglichen werden `id`, `importRunId`, `sourceSheetId`,
`sourceRowNumber`, `masterId` und `ihkLocationId`. Vor dem Vergleich werden
Unicode (NFC) und alle Whitespace-Folgen (Leerzeichen, Tabs, CR/LF, NBSP)
normalisiert. Der gespeicherte Text wird **nicht** verändert.

## Ursache der Mehrfachanzeige

1. Das Quellregister enthält dieselben Fälle mehrfach (Zeilen 1–10,
   11–20, 21–30).
2. Der Importer hat bisher alle 30 normalisierten Zeilen ohne Inhaltsabgleich
   eingefügt.
3. Die API gibt alle Zeilen des letzten erfolgreichen `ImportRun` aus. Sie hat
   keine zusätzlichen Duplikate erzeugt, aber die 30 Quellzeilen unverändert
   weitergereicht.

## Bereinigung

Für bestehende Datenbanken gibt es ein Dry-Run-/Apply-Skript:

```bash
npm -w backend run dedupe:case-examples              # Dry-Run
npm -w backend run dedupe:case-examples -- --apply   # Backup + Löschen
```

Das Skript:

- gruppiert je `importRunId` und Inhalts-Fingerprint,
- behält die erste Quellzeile (kleinste `sourceRowNumber`),
- löscht nur exakte Duplikate,
- schreibt vor dem Löschen ein JSON-Backup (alle Zeilen, gelöschte Zeilen,
  behaltene Zeilen),
- korrigiert die Zähler des betroffenen `ImportRun` auf den verbleibenden
  Bestand,
- lässt unterschiedliche Lösungen auch bei gleichem Titel stehen,
- ist idempotent (zweiter Lauf findet nichts mehr).

Backup-Standard: `backups/` neben der SQLite-Datei
(`/app/data/backups/` im Docker-Container). Mit `--backup <Pfad>` und
`--run <importRunId>` einschränkbar.

## Import-Korrektur

`persistImport()` führt je Lauf ein `Set` der Inhalts-Fingerprints. Ist ein
Fingerprint bereits vorhanden, wird die Zeile übersprungen. Die Rohzeilen
bleiben in `IhkRawRow` vollständig erhalten. Ein Lauf enthält damit 12 statt
30 Fallbeispiele; ein weiterer identischer Lauf wiederum 12.

## Ergebnis

| | vorher | nachher |
|---|---:|---:|
| Zeilen im letzten Lauf | 30 | 12 |
| Exakte Duplikate | 18 | 0 |
| „13-Jähriger“-Varianten | 3 | 3 |

Die drei Varianten:

| Zeile | Musterantwort | Rechtslehre |
|---:|---|---|
| 3 | Festhalten nach §229 BGB | §19 StGB, §127 StPO, §229 BGB |
| 13 | Festhalten nach §229 BGB | §19 StGB, §127 StPO |
| 23 | Festhalten nach §127 StPO | §19 StGB, §127 StPO |

## Grenzen

- Die Zähler des vom Cleanup betroffenen `ImportRun` werden auf den verbleibenden
  Bestand korrigiert (`caseExamples` neu gezählt, `dataRecords` um die tatsächlich
  gelöschten Zeilen reduziert). Andere Läufe bleiben unverändert.
- Je Importlauf wird ein Snapshot angelegt. Die Bereinigung wirkt je Lauf;
  ältere Läufe bleiben als Historie erhalten.
- Die drei „13-Jähriger“-Einträge bleiben sichtbar, weil ihre Lösungen
  unterschiedlich sind. Eine fachliche Zusammenführung wäre eine redaktionelle
  Entscheidung, keine technische Duplikatbereinigung.
