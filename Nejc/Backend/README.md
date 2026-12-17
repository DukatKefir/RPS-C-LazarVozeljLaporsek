# Lokalni Desktop Buddy backend

Backend za namiznega prijatelja H.E.L.P.Y (Henry Elias LaPapilon jr (younger)) v slogu Clippyja. Z njim se lahko pogovarjaš o običajnih stvareh, nadaljuješ prejšnji pogovor ter ga prosiš, naj ustvari datoteko, odpre mapo ali zažene Kalkulator. Jezikovni model deluje na tvojem računalniku prek **Ollama**. Ni plačljivih API-jev, ključev ponudnikov ali obvezne prijave.

To je Nejčev backend del projekta. Lik, prosojno okno ob opravilni vrstici in animacije implementira frontend ekipa. Za preizkus pogovora je že priložen terminalski odjemalec.

## Namestitev in zagon z dvoklikom

- `Nejc\Installer\DesktopBuddySetup.exe` namesti H.E.L.P.Y v `%USERPROFILE%\DesktopBuddy`. V oknu izbereš **spletno različico** (privzeto izklopljeno) in bližnjici. Po potrebi prenese prenosni Node.js 24 (preveri SHA-256 z nodejs.org), namesti Ollama prek `winget`, prenese model `qwen3:8b`, ustvari bližnjici »H.E.L.P.Y« in vnos v **Nastavitve > Aplikacije**.
- Če je H.E.L.P.Y že nameščen, isti EXE (ali Spremeni/Odstrani v Aplikacijah) ponudi:
  - **Popravi**: ponovno razširi datoteke, preveri Node.js, Ollamo in model; ohrani `.env` (žeton, mape), `data` in `workspace`.
  - **Spremeni**: vklopi ali izklopi spletni dostop in bližnjici, brez ponovnega prenosa.
  - **Posodobi z GitHuba**: preveri zadnji commit, ki je spremenil mapo `Nejc` na veji `Nejc` repozitorija `DukatKefir/RPS-C-LazarVozeljLaporsek`, in prenese nove datoteke (`Backend`, `Assets`, `Start\Buddy.exe`, installer). Ohrani `.env`, `data` in `workspace`. Repozitorij je javen; če postane zaseben, installer to pove, dostop pa dobiš z okoljsko spremenljivko `GITHUB_TOKEN` osebe, ki ima pravice. Posodobitev zaženeš tudi iz H.E.L.P.Y (desni klik > Preveri posodobitve). Na GitHub gre le, ko to izbereš sam. Ljudje dobijo le to, kar je potisnjeno (push) na vejo `Nejc`; po spremembi backenda najprej poženi `build.cmd`, nato commit in push.
  - **Odstrani**: izbriše program, bližnjici in vnos v Aplikacijah. Datoteke v `workspace` ostanejo. Model izbriše le, če to obkljukaš; Ollama ostane nameščena, ker jo lahko uporabljajo drugi programi.
  - Pred popravilom ali odstranitvijo installer sam zapre H.E.L.P.Y.
- Možnosti brez okna: `--target <mapa>`, `--install|--repair|--modify|--update|--uninstall`, `--online|--offline`, `--no-shortcuts`, `--remove-model`, `--force-node`, `--yes`.
- `Nejc\Start\Buddy.exe` po potrebi zažene Ollamo in backend (skrito, dnevnik v `Backend\data\backend.log`), nato pokaže lik H.E.L.P.Y nad opravilno vrstico. Klik na lik odpre okno za pogovor, lik lahko premakneš z miško, desni klik ponudi Nov pogovor in Zapri. Slike so v `Nejc\Assets`: `idle.png` (miruje), `thinking.png` (čaka na model) in `talking.png` (odgovarja); manjkajoča slika se nadomesti z `idle.png`. Vse morajo imeti enako velikost platna (2000×2000) in prosojno ozadje. Ob zaprtju lika se ustavi tudi backend.
- Oba EXE zgradiš z `Nejc\Installer\build.cmd` (uporabi `csc.exe`, ki je del Windows). Ikona `Nejc\Assets\helpy.ico` je narejena iz `idle.png`; ob novi sliki jo ustvari znova.

## Zagon na Windows (za razvoj)

V PowerShellu uporabi `npm.cmd` namesto `npm`, če je izvajanje skript onemogočeno.

Potrebuješ **Node.js 24.x** in brezplačno [Ollama](https://ollama.com/download). Ollama lahko namestiš tudi z:

```powershell
winget install --id Ollama.Ollama --exact --scope user
```

Nato v mapi `Nejc`:

```powershell
npm ci
npm run setup:local
npm start
```

`setup:local` prenese lokalni model **Qwen3 8B**, preveri, da model ni oblačni, pripravi `.env` z naključnim lokalnim žetonom in doda zaznane mape `namizje`, `dokumenti`, `prenosi`. Model ima približno 5,2 GB prenosa; potrebuješ še pomnilnik za izvajanje. Prvi prenos potrebuje internet, običajen pogovor po namestitvi deluje brez njega. Glej [podatke in licenco modela](https://ollama.com/library/qwen3:8b).

V drugem terminalu v isti mapi zaženi:

```powershell
npm run chat
```

Primeri sporočil:

- »Živjo, ime mi je Nejc.« in nato »Kako mi je ime?«
- »Razloži mi razliko med RAM in diskom.«
- »Ustvari datoteko ideja.txt z vsebino Moj prvi projekt.«
- »Odpri dokumente.«
- »Kaj je v mapi prenosi?«
- »Preberi datoteko ideja.txt.«
- »Odpri kalkulator.«

Z `/nov` začneš nov pogovor, z `/izhod` zapreš odjemalca. `npm run doctor` preveri dostopnost lokalnega modela. `npm start` pusti backend v ločenem terminalu; terminalski pogovor zahteva, da backend teče.

## Podprta opravila

| Opravilo | Kaj naredi |
| --- | --- |
| `create_file` | ustvari UTF-8 datoteko in po potrebi nadrejene mape |
| `create_directory` | ustvari mapo |
| `open_directory` | pošlje zahtevo Raziskovalcu za odpiranje mape |
| `list_directory` | vrne največ 200 vnosov v mapi |
| `read_file` | prebere besedilno datoteko UTF-8 do 32 KiB |
| `open_app` | odpre katerikoli program iz menija Start (Steam, Word, Discord, Kalkulator …), brez argumentov |
| `delete` | premakne v Koš datoteko ali prazno mapo, vedno šele po potrditvi |
| `edit_file` | v obstoječo besedilno datoteko doda besedilo ali odstrani vrstico; prej shrani varnostno kopijo |
| `find` | poišče mapo ali datoteko po delu imena in vrne do 20 točnih poti |
| `weather` | samo spletna različica: trenutno vreme v kraju (Open-Meteo) |
| `wiki` | samo spletna različica: povzetek s slovenske Wikipedije z virom |
| `organize` | pospravi datoteke v mapi v podmape po vrsti (Slike, Dokumenti, Video, Glasba, Arhivi, Programi, Ostalo); najprej pokaže načrt, premakne šele po odgovoru »da« |
| `create_directories` | ustvari do 30 map naenkrat (npr. Šola/Matematika, Šola/Fizika) |

Buddy opravi eno opravilo na sporočilo. Deluje v `workspace/` in dodatnih mapah, ki jih nastavi lokalni uporabnik. Obstoječih datotek ne prepisuje. Brisanje, poljubni sistemski ukazi in samodejno klikanje po drugih aplikacijah še niso vključeni.

**Programi:** seznam pride iz menija Start (`Get-StartApps`), zagon gre prek `shell:AppsFolder`, enako kot klik v meniju. Slovenska imena (kalkulator, beležnica, nastavitve …) se prevedejo; če ime ustreza več programom, H.E.L.P.Y vpraša, katerega. Nikoli ne zažene lupin in sistemskih orodij (Command Prompt, PowerShell, Terminal, urejevalnik registra), odstranjevalnikov in spletnih povezav, niti poljubne datoteke .exe iz map.

**Brisanje:** vsako brisanje najprej vpraša. V oknu `Buddy.exe` se odpre okno »Potrdi brisanje« z izjavo, da uporabnik briše na lastno odgovornost in razvijalci ne odgovarjajo za izgubo podatkov (privzeti gumb je »Ne«); v terminalu potrdiš z »da«. Datoteke gredo v Koš, od koder jih obnoviš. Neprazne mape ne briše. Preklic brez klica modela: `POST /chat/cancel`. Zaklenjene mape (System32 …) ostanejo izključene.

**Urejanje:** `edit_file` doda besedilo na konec datoteke (`append`) ali odstrani vrstico, ki vsebuje dano besedilo (`remove`); če ga vsebuje več vrstic, vpraša katero. Ureja le besedilne datoteke UTF-8 do 32 KiB, nikoli skript in programov (`.bat`, `.ps1`, `.vbs`, `.exe` …). Pred vsako spremembo shrani prejšnjo različico v `data/backups`.

**Več opravil:** iz enega sporočila izvede do 5 opravil po vrsti (npr. mapa in datoteka v njej); prva napaka ustavi ostala.

### Organizator

- **Pospravljanje:** »Pospravi mapo prenosi« pokaže načrt premikov. Premik se izvede samo, če je naslednje sporočilo »da«; vsako drugo sporočilo načrt prekliče. Model sam premika ne more potrditi. Ničesar ne izbriše in ne prepiše (če ime v ciljni mapi že obstaja, datoteko preskoči). Bližnjic (`.lnk`, `.url`), skritih datotek in nedokončanih prenosov ne premika. Korena diska in domače mape ne pospravlja. Največ 500 datotek naenkrat, samo datoteke na prvi ravni mape.
- **Struktura map:** »Naredi mape za šolo: matematika, fizika« ustvari vse mape v enem koraku. Vse poti se preverijo, preden se ustvari prva.
- **Urnik ali seznam opravil:** »Naredi mi tedenski urnik v urnik.md« ustvari pregledno datoteko Markdown s seznamom ali tabelo. Daljša vsebina lahko traja do 2 minuti.

### Dostop do diska in zaklenjene mape

`setup:local` doda mapo `disk` (koren sistemskega diska, npr. `C:\`), zato Buddy dostopa do map po celem računalniku. Vsak rezultat vsebuje polje `location` s točno absolutno potjo, ki jo Buddy pove v odgovoru. Absolutne poti v sporočilu (npr. `C:\Users\Ime\Slike`) backend sam pretvori v dovoljeno mapo.

Za vsa opravila, tudi branje in iskanje, so zaklenjene: `Windows` (z `System32`), `Program Files`, `Program Files (x86)`, `ProgramData`, `$Recycle.Bin`, `System Volume Information`, `Recovery`, `Boot`, uporabnikov `AppData` (zagonska mapa, profili brskalnikov) in `.ssh` ter Buddyjeva `.env` in `data`. Zaklenjeno je tudi vse, kar se zažene samodejno: datoteke in mape z začetno piko v domači mapi (`.bashrc`, `.gitconfig`, `.config`), profili `PowerShell` in `WindowsPowerShell` ter mape `.git` (kljuke ob commitu) kjerkoli na disku. Celotna ciljna pot se preveri, preden se ustvari katerakoli mapa. Zaklep preveri delavec pri vsakem delu poti, preden kaj ustvari, zato ga model ne more obiti. Iskanje (`find`) preskoči zaklenjene mape in povezave ter se ustavi po 5000 mapah, 5 sekundah ali 20 zadetkih.

Pogovor ima spomin v pomnilniku backend procesa: do 20 zadnjih izmenjav, največ 50 pogovorov. Količina zgodovine se prilagodi kontekstu modela (pri `BUDDY_OLLAMA_NUM_CTX=4096` približno 6.000 znakov, pri 8192 približno 18.000). Pri daljših pogovorih najstarejša sporočila odpadejo, pogovori brez aktivnosti 30 minut pa se izbrišejo. Vsebina posameznega odgovora je v spominu omejena na 12.000 znakov. Ob ponovnem zagonu se zgodovina izbriše; na disk se pogovori ne shranjujejo.

## Lokalno izvajanje

Brez spletne različice (`BUDDY_ONLINE=0`, privzeto) backend dostopa samo do lokalnega naslova Ollama in ne sledi preusmeritvam.

**Spletna različica** (`BUDDY_ONLINE=1`) doda dve opravili: `weather` (trenutno vreme in temperatura v kraju, [Open-Meteo](https://open-meteo.com)) in `wiki` (kratek povzetek s [slovenske Wikipedije](https://sl.wikipedia.org)). Backend kliče samo `geocoding-api.open-meteo.com`, `api.open-meteo.com` in `sl.wikipedia.org`, prek HTTPS, z omejitvijo 10 s in 512 KiB na odgovor; preusmeritev na drug strežnik zavrne. Tem storitvam se pošlje le ime kraja ali iskani pojem, nikoli pogovor ali datoteke. Splošnega brskanja po spletu namenoma ni, ker bi lahko spletna stran modelu podtaknila navodila, model pa ima dostop do map. Model v obeh različicah pozna današnji datum.

Backend nikoli ne sledi preusmeritvam pri Ollami. Pred vsakim klicem modela preveri metapodatke ter zavrne oblačne modele. Noben del backenda ne kliče plačljivega ponudnika. Za izklop oblačnih funkcij tudi v samostojni aplikaciji Ollama nastavi `OLLAMA_NO_CLOUD=1` v uporabniških okoljskih spremenljivkah Windows in ponovno zaženi Ollama, kot opisuje [uradni FAQ](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features). Če nastavitveni skript sam zažene strežnik Ollama, to spremenljivko nastavi za ta proces.

Model izbira preverjena opravila. Datotečna opravila gredo prek skritega procesa CMD, ki zažene fiksen Node worker. Uporabniške poti in vsebina potujejo po standardnem vhodu, ne kot ukaz lupine. Beležnica, Kalkulator in Raziskovalec se zaženejo neposredno z ločenimi argumenti. `launched` pomeni, da je Windows sprejel zagon procesa; backend ne preverja, ali se je okno prikazalo na zaslonu.

## Nastavitve

`setup:local` ustvari `.env`; ročno lahko izhajaš iz `.env.example`. `.env` je izključen iz Gita.

```dotenv
BUDDY_PORT=43123
BUDDY_WORKSPACE=./workspace
BUDDY_DATA=./data
BUDDY_AI_PROVIDER=ollama
BUDDY_OLLAMA_URL=http://127.0.0.1:11434
BUDDY_OLLAMA_MODEL=qwen3:8b
BUDDY_OLLAMA_NUM_CTX=4096
BUDDY_OLLAMA_KEEP_ALIVE=2m
BUDDY_FOLDERS='{"dokumenti":"C:/Users/Nejc/Documents","prenosi":"C:/Users/Nejc/Downloads"}'
```

Poti v `BUDDY_FOLDERS` so primeri: uporabi svoje obstoječe lokalne mape. Alias `workspace` je rezerviran. Za nove nastavitve ponovno zaženi backend. Za druge lokalne modele nastavi `BUDDY_OLLAMA_MODEL` pred zagonom `setup:local`; podprt je lokalni format GGUF in strukturiran JSON odgovor. Hitrost ter kakovost slovenščine sta odvisni od modela in strojne opreme.

### Poraba pomnilnika

Največ RAM-a porabi lokalni model, ne backend. Izmerjeno na tem računalniku (model v celoti v RAM-u):

| Nastavitev | RAM modela |
| --- | --- |
| `qwen3:8b`, kontekst 8192 (prej) | 6,22 GB |
| `qwen3:8b`, kontekst 4096 (privzeto) | 5,54 GB |
| `qwen3:4b`, kontekst 4096 | 2,97 GB |

- `BUDDY_OLLAMA_NUM_CTX` določa kontekst (večji = daljši spomin in več RAM-a).
- `BUDDY_OLLAMA_KEEP_ALIVE` določa, kako dolgo ostane model naložen po zadnjem sporočilu (privzeto `30m`; `0` = takoj sprosti, a vsak odgovor traja dlje).
- **Prilagajanje računalniku:** `setup:local` (tudi installer ob namestitvi in popravilu) prebere RAM in grafične kartice ter v `.env` zapiše profil. Že izbranega modela ne zamenja.

| Računalnik | Model | Kontekst | Model ostane naložen |
| --- | --- | --- | --- |
| ≥ 24 GB RAM | qwen3:8b | 8192 | 2 h |
| 16–24 GB | qwen3:8b | 4096 | 2 h |
| 14–16 GB | qwen3:8b | 4096 | 30 min |
| 9–14 GB | qwen3:4b | 4096 | 30 min |
| < 9 GB | qwen3:1.7b | 4096 | 10 min |

  Grafična enota: NVIDIA uporabi Ollama sama (CUDA); za AMD Radeon in Intel Arc/Iris se vklopi Vulkan (`BUDDY_OLLAMA_VULKAN=1`); starejša Intel UHD grafika ostane izklopljena, ker je pogosto počasnejša od procesorja. Več RAM-a odgovorov ne pospeši, omogoči pa daljši spomin pogovora in daljše zadrževanje modela.
- **Hitrost:** backend ob zagonu model naloži in obdela navodila (ogrevanje), zato je že prvi odgovor hiter. Ollama uporabi vgrajeno grafično enoto (npr. Intel Arc) prek Vulkan (`OLLAMA_VULKAN=1`, `OLLAMA_IGPU_ENABLE=1`); installer to nastavi kot uporabniški spremenljivki okolja. Izmerjeno na Intel Core Ultra 9 285H: prvi odgovor 5 s (prej 34 s), naslednji okoli 4 s; skupaj okoli 5 GB RAM-a. H.E.L.P.Y privzeto odgovarja kratko (1 do 3 stavke).
- Ob zaustavitvi backenda (Ctrl+C) se model takoj sprosti iz pomnilnika.
- Če Ollamo zažene `setup:local`, vklopi tudi `OLLAMA_FLASH_ATTENTION=1` in `OLLAMA_KV_CACHE_TYPE=q8_0`, kar dodatno zmanjša pomnilnik konteksta. Za samostojno aplikacijo Ollama ju lahko nastaviš v uporabniških okoljskih spremenljivkah Windows.
- `npm start` zažene Node z manjšo kopico (`--max-old-space-size=64 --max-semi-space-size=1`); vsak delavec za opravila ima omejitev 32 MB.

Za računalnik z manj pomnilnika lahko uporabiš `qwen3:4b` (približno 2,5 GB prenosa). Na tem računalniku sta nameščena oba modela, izbran je `qwen3:8b`; manjši model lahko slabše oblikuje slovenske stavke.

Za preizkus brez nameščenega modela nastavi `BUDDY_AI_PROVIDER=mock`. Ta način ne omogoča prostega pogovora, podpira pa neposredna opravila in ukaze:

```text
/ustvari "zapiski/ideja.txt" "Pozdravljen"
/mapa "zapiski/nov"
/odpri "dokumenti"
/seznam "prenosi"
/preberi "zapiski/ideja.txt"
/aplikacija kalkulator
```

## Razvoj in povezava s frontend delom

```powershell
npm run dev
npm run check
npm test
```

Projekt nima zunanjih npm odvisnosti. Testi preverijo datotečna opravila v procesu CMD, spomin pogovora, izolacijo pogovorov, omejitve datotek, validacijo poti, zaščito pred oblačnimi modeli in lokalni API. Namizni zagoni se v avtomatiziranih testih nadomestijo s testnim izvajalnikom, da testi ne odpirajo oken. Lokalni API in Windows junction test potrebujeta dovoljenja, ki jih omejen peskovnik lahko blokira.

Glavni Electron proces hrani žeton in kliče backend, renderer pa dobi omejene metode prek preload vmesnika. Priložen odjemalec sam ustvari `conversationId`, zato lahko vsako pogovorno okno ohranja svoj kontekst. Nastavitve lika: `hover`, `leave`, `peeking`, `visible`, `thinking` in zadnji izid opravila.

- [Pogodba API](../Porocila/Pogodba_API.docx)
- [Odjemalec za glavni proces](examples/backend-client.js)
- [Tehnični načrt](../Porocila/Tehnicni_nacrt.docx)
- [Poročilo o backendu](../Porocila/Porocilo_Buddy_backend.docx)
- Tedenska poročila: [1](../Porocila/Teden_1_Tehnicni_nacrt.docx), [2](../Porocila/Teden_2_ER_diagram_in_prijava.docx), [3](../Porocila/Teden_3_Baza_in_prva_funkcionalnost.docx), [4](../Porocila/Teden_4_Kljucne_funkcionalnosti.docx), [5](../Porocila/Teden_5_Uporabnisko_testiranje.docx), [6](../Porocila/Teden_6_Izboljsave_po_testiranju.docx) in [ER diagram](../Porocila/ER_diagram.png)
- [Skupni GitHub repozitorij](https://github.com/DukatKefir/RPS-C-LazarVozeljLaporsek)

Mapa `src/` vsebuje API, planer, lokalnega AI ponudnika in izvajalnike opravil. `scripts/` vsebuje pripravo lokalnega modela, diagnostiko in terminalski pogovor. Dnevnik `data/audit.jsonl` hrani čas, identifikator, tip in stanje opravila, brez besedila pogovorov ali vsebine datotek.

## Spletna stran

Spletna stran z registracijo in prijavo je v sosednji mapi [`../Website`](../Website) (PHP + SQLite). Poročila in dokumentacija (Word) so v [`../Porocila`](../Porocila).
