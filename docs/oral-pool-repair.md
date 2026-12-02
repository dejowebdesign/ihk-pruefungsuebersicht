# Reparatur des mündlichen Fragenpools (377 → 604)

## Ursache

Eine Produktionsdatenbank aus Phase 10 enthält **9 Themenbereiche und 377
Fragen**. Das aktuelle Image enthält 604 Seed-Fragen und 8 Themenbereiche.

`docker-entrypoint.sh` führt `prisma db push` aus, nicht `prisma migrate deploy`.
Die Datenmigration `20261101000000_percent_scoring_8_themes` wird deshalb auf
einem per `db push` erzeugten Volume nie ausgeführt. Beim Start kollidiert
`seedOralPool()` dann mit dem UNIQUE-Constraint auf `OralTheme.orderKey`:

```
Unique constraint failed on the fields: (`orderKey`)
```

Der alte Startcode protokollierte den Fehler nur und startete die API trotzdem.
Ergebnis: `/api/health` meldet `ok`, der Editor zeigt aber weiterhin 377 Fragen.

## Was die Reparatur macht

`backend/src/oral/migrate-themes.ts` führt die Phase-11-Datenmigration
idempotent in einer Transaktion aus:

1. Alle vorhandenen `orderKey`-Werte werden außerhalb des Zielbereichs geparkt.
2. Fragen des alten Themes `Gewerberecht / Bewachungsverordnung` werden auf das
   gemeinsame RdOesO-Theme umgehängt.
3. Die 8 Themen aus `ORAL_THEMES` erhalten exakt `orderKey`, `weight` und
   `questionsPerExam`.
4. Leere Alt-Themes werden gelöscht; ein nicht-leeres unbekanntes Theme führt
   zu einem Fehler und einem vollständigen Rollback.
5. Bestehende Prüfungen werden **nur dann** auf `scoringVersion = 1` gesetzt,
   wenn ihre gespeicherten Item-Gewichte nachweislich Punktewerte des alten
   Modells sind. Echte Prozent-Prüfungen (`18/10/9`) bleiben auf `2`.
6. Danach ergänzt `ensureOralPoolSeeded()` die 227 fehlenden Seed-Fragen per
   Upsert nach `excelId`.

Nicht verändert werden: `OralQuestion.id`, `excelId`, manuelle Fragen,
archivierte Fragen, `OralExamQuestion`-Snapshots, Bewertungen, Kommentare,
Antworten, Ergebnisse und PDF-Daten. Es wird weder `deleteMany` noch ein
Datenbank-Reset verwendet.

## Automatische Startreparatur

Nach dem Deployment des neuen Images läuft die Reparatur beim Start:

```
Oral theme/scoring migration applied.
Oral question pool seeded: 8 themes, 604 questions
```

Schlägt die Initialisierung fehl, beendet sich der Prozess mit Exit-Code 1. Die
API meldet dann **keinen** gesunden Zustand; Docker/Portainer zeigt den Fehler
und der Healthcheck schlägt fehl.

## Produktionsverfahren (nur nach Freigabe)

> Die Produktivdatenbank darf nicht aus der Entwicklungsumgebung verändert
> werden. Vor jedem Eingriff ist ein Backup zu erstellen und zu prüfen.

### 1. API stoppen

```bash
docker compose stop ihk-api
```

### 2. Backup erstellen und prüfen

Das Reparatur-Skript erstellt das Backup selbst und prüft es mit
`PRAGMA integrity_check`, **bevor** es `prisma db push` oder die Datenreparatur
ausführt. Es verweigert die Arbeit, wenn eine SQLite-`-wal`-Datei vorhanden ist
(dann wurde der Container nicht sauber beendet).

```bash
# Volume-Namen ermitteln
docker volume ls | grep ihk-data

# Reparatur in einem einmaligen Container ausführen.
# Die API bleibt gestoppt; das Skript nutzt dasselbe Volume und DATABASE_URL.
docker compose run --rm --entrypoint sh ihk-api \
  -c 'npx tsx src/scripts/repair-oral-pool.ts'
```

Das Skript gibt den Backup-Pfad aus, z. B.:

```
Backup created and verified: /app/data/backups/ihk.db.2026-12-02T22-00-00-000Z.backup
```

Backup zusätzlich aus dem Volume auf den Host kopieren:

```bash
docker cp ihk-pruefungsuebersicht-api:/app/data/backups/<datei>.backup ./ihk.db.backup
```

### 3. API starten

```bash
docker compose up -d ihk-api ihk-web
docker compose logs -f ihk-api
```

Erwartete Logzeilen:

```
Oral theme/scoring migration applied.
Oral question pool seeded: 8 themes, 604 questions
IHK Prüfungsübersicht API listening on http://localhost:3001
```

### 4. Verifizieren

```bash
# 8 Themen
curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" \
  http://localhost:12001/api/oral/themes

# Gesamtzahl aktiver Fragen (604 + eventuelle manuelle Fragen)
curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" \
  'http://localhost:12001/api/oral/pool?limit=1'
```

Direkte DB-Prüfung im Container:

```bash
docker exec ihk-pruefungsuebersicht-api node -e '
const {PrismaClient}=require("@prisma/client");
(async()=>{const db=new PrismaClient();
console.log({
  total: await db.oralQuestion.count(),
  active: await db.oralQuestion.count({where:{active:true}}),
  inactive: await db.oralQuestion.count({where:{active:false}}),
  themes: await db.oralTheme.count(),
  orphanQuestions: await db.oralQuestion.count({
    where: { themeId: { notIn: (await db.oralTheme.findMany({select:{id:true}})).map(t=>t.id) } },
  }),
});
await db.$disconnect();})()'
```

Erwartet: `total` mindestens 604, `themes` 8, `orphanQuestions` 0. Bei
manuellen Fragen ist `total` entsprechend größer.

## Rollback

Nur wenn die Verifikation fehlschlägt:

```bash
docker compose stop ihk-api
docker run --rm \
  -v <volume>:/app/data \
  -v "$PWD":/backup \
  --entrypoint sh <image> \
  -c 'cp /backup/ihk.db.backup /app/data/ihk.db'
docker compose up -d ihk-api
```

Für einen vollständigen Rollback zusätzlich das alte Image deployen; das neue
Image würde die Reparatur beim Start erneut ausführen.

## Warum kein `prisma migrate deploy`?

Die Alt-Datenbank wurde mit `prisma db push` erzeugt und hat keine
`_prisma_migrations`-Historie. `migrate deploy` bricht dort mit `P3005`
("database schema is not empty") ab. Eine Baseline wäre möglich, würde aber die
vorhandene Datenstruktur nicht reparieren. Deshalb bleibt `db push` der
Schema-Schritt; die Datenreparatur ist explizit, transaktional und idempotent
im Anwendungscode implementiert.
