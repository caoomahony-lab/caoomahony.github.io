import { ARTISTS, FEATURES, PACK, asScore, audioWork, bestMatches, canShift, compareGrid, museSketches, readPack } from "../similarity/artist-comparison.js";
import { ArtistPreview, playbackNotes, readReference } from "../playback/artist-preview.js";
import { classifyLocalMusicFile, analyzeLocalAudioFile } from "../music/local-audio.js";
import { browserStorage } from "./browser-storage.js";

const create = (tag, cls = "", text = "") => {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = text;
  return node;
};
function button(label, title, action, cls = "") {
  const node = create("button", cls, label);
  node.type = "button";
  node.title = title;
  node.onclick = action;
  return node;
}
function option(value, title) {
  const el = create("option","",title);
  el.value = value;
  return el;
}
function link(title, url) {
  const a = create("a","",title);
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}
const STORE = "harmonic-savant:artist-scores:v1";
const SHORT = ["Me","Chopin","Rach.","Bach","Muse","Beeth."];
const num = n => n < .0005 && n > 1e-12 ? "<.001" : n.toFixed(3);
const pct = n => (n * 100).toFixed(1) + "%";
const kindLabel = work => work.kind === "sketch" ? "Chord sketch" : work.kind === "audio" ? "Audio estimate" :
  work.git ? "MIDI score" : "Local score";
const canPlay = work => !!(work?.file || work?.git || work?.notes);
const scoreOnly = w => w.kind === "score" && !!w.notes && /^sha256:[a-f0-9]{64}$/.test(w.sourceId);

async function importFile(file) {
  if (/\.json$/i.test(file.name)) {
    if (file.size > 12*1024*1024) throw new Error("Music pack exceeds 12 MiB.");
    return readPack(JSON.parse(await file.text()));
  }
  if (classifyLocalMusicFile(file) === "audio") {
    return [audioWork(file.name, await analyzeLocalAudioFile(file), file)];
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../similarity/artist-import-worker.js",import.meta.url), {type:"module"});
    const done = (work, error) => {
      clearTimeout(timer);
      worker.terminate();
      if (error) reject(new Error(error));
      else resolve([{...work,file}]);
    };
    const timer = setTimeout(() => done(null,"Score analysis exceeded two minutes."),120000);
    worker.onmessage = ({data}) => done(data.work,data.error);
    worker.onerror = event => done(null,event.message || "Score analysis failed.");
    try { worker.postMessage(file); } catch (error) { done(null,error.message); }
  });
}

export class ArtistLab {
  constructor(root, {getOpen, openFile, stopOther}) {
    this.root = root;
    this.getOpen = getOpen;
    this.openFile = openFile;
    this.stopOther = stopOther;
    this.works = ARTISTS.map(() => []);
    this.personal = ARTISTS.map(() => []);
    this.selected = ARTISTS.map(() => "");
    this.feature = "verticalIntervals";
    this.align = true;
    this.pair = [1,2];
    this.pairIndex = 0;
    this.preview = new ArtistPreview(message => this.updatePlaying(message));
    this.nav = create("nav","artist-nav");
    this.nav.setAttribute("aria-label","Music tools");
    this.vizLink = create("a","","Visualizer");
    this.vizLink.href = "#visualizer";
    this.labLink = create("a","","Compare artists");
    this.labLink.href = "#compare";
    this.labLink.title = "Compare two pieces or entire sets of works by six artists.";
    this.nav.append(this.vizLink,this.labLink);
    root.prepend(this.nav);
    this.shell = create("section","artist-lab");
    this.shell.hidden = true;
    root.append(this.shell);
    window.addEventListener("hashchange", () => this.route());
    this.route();
  }
  route() {
    const show = location.hash === "#compare";
    this.root.classList.toggle("view-artists",show);
    this.shell.hidden = !show;
    this.vizLink.setAttribute("aria-current",show ? "false":"page");
    this.labLink.setAttribute("aria-current",show ? "page":"false");
    if (show) {
      this.stopOther();
      if (!this.started) { this.started = true; this.build(); this.load(); }
    } else this.preview.stop();
    if (show || location.hash === "#visualizer") window.scrollTo(0,0);
  }
  build() {
    this.shell.innerHTML = `
      <header class="al-head">
        <div>
          <h1>Compare artists</h1>
          <p>Choose the pieces, then select a square to hear the pair and see what differs.</p>
        </div>
      </header>
      <div class="al-notes">Your files stay in this browser. You can add audio, MIDI, MusicXML, MXL or a music pack (.json).</div>
      <div class="al-status" role="status"></div>
      <div class="al-picks"></div>
      <div class="al-switches"></div>
      <div class="al-controls"><div class="al-features" role="group" aria-label="What to compare"></div>
        <label title="Find the single transposition that makes this feature closest for each pair."><input type="checkbox" checked> Align keys</label></div>
      <p class="al-question"></p>
      <div class="al-analysis">
        <section class="al-block"><div class="eyebrow">Distance matrix</div><div class="al-grid"></div>
          <p>Closer to 0 means more alike on this feature. A dash means there is no usable comparison.</p>
          <div class="al-nearest"></div>
        </section>
        <section class="al-block al-detail" aria-label="Pair details"></section>
      </div>
      <p class="al-caution">Muse presets cover chord sketches only. Add a Muse file for a full piece. Audio estimates can miss notes, especially in dense mixes.</p>
      <details class="al-method"><summary>How to read the results · Sources and credits</summary></details>`;
    const find = cls => this.shell.querySelector("." + cls);
    this.status = find("al-status");
    this.picks = find("al-picks");
    this.switches = find("al-switches");
    this.features = find("al-features");
    this.alignBox = this.shell.querySelector("input");
    this.alignBox.onchange = () => { this.align = this.alignBox.checked; this.refresh(); };
    this.question = find("al-question");
    this.grid = find("al-grid");
    this.nearest = find("al-nearest");
    this.detail = find("al-detail");
    this.method = find("al-method");
    this.file = create("input");
    this.file.hidden = true;
    this.file.type = "file";
    this.file.multiple = true;
    this.file.accept = ".json,.musicxml,.xml,.mxl,.mid,.midi,audio/*,.wav,.mp3,.m4a,.ogg,.flac,.aac,.opus,.webm";
    this.file.onchange = () => {
      const files = [...this.file.files];
      this.file.value = "";
      if (files.length) this.addFiles(this.target,files);
    };
    this.shell.append(this.file);
    this.myActions = create("div","al-actions");
    this.myActions.append(
      button("Add my music","Choose files or your private music pack.",()=>this.choose(0),"al-primary"),
      button("Use open piece","Use the piece open in the visualizer for this comparison.",()=>this.useOpen()));
    for (const [key,[name,hint]] of Object.entries(FEATURES)) {
      const btn = button(name,hint,()=>{this.feature = key; this.refresh();});
      btn.dataset.feature = key;
      this.features.append(btn);
    }
    this.method.append(
      create("p","","The matrix compares the selected works only. All works reports the mean distance across every supported pair, giving each pair equal weight. For an artist with imported files, All works uses those files alone. The inspector starts with the closest supported pair."),
      create("p","","Each distance is half the sum of absolute differences between two distributions. Zero means identical shares on that measure. One means no overlap. These numbers do not measure artistic quality or establish influence."),
      create("p","","Note mix and bass use sounding time. Align keys tests all twelve transpositions independently for each pair on the chosen feature. It does not estimate the key or change playback. Harmony counts distinct pairs of pitch classes by how long they overlap. A fifth and its inversion, a fourth, go in the same bin."),
      create("p","","Top line tracks the highest newly struck notes in semitones. Rhythm compares successive gaps between attacks. Chord timing compares durations of unchanged pitch sets and lowest notes against the piece’s median. Duration ratios use quarter-octave log bins."),
      create("p","","Audio uses detected pitch classes, interval pairs and available bass estimates per frame. Each chord in a sketch has equal weight. Sketches omit the original melody, voicing, bass and timing. Score and sketch previews are synthesized. Imported audio plays from the local file."),
      create("p","","Muse chord references"));
    for (const sketch of museSketches()) {
      const p = create("p");
      p.append(link(sketch.title,sketch.url),document.createTextNode(" · "+sketch.line.replaceAll(" "," → ")));
      this.method.append(p);
    }
    this.renderChoices();
    this.refresh();
  }
  async load() {
    this.status.textContent = "Loading piano scores…";
    this.shell.inert = true;
    try {
      const response = await fetch("./public/artists/scores.json", {signal: AbortSignal.timeout(15000)});
      if (!response.ok) throw new Error("Could not load the piano scores.");
      const data = await response.json();
      const records = data.records.map(r => ({...asScore(r.title,r), git:r.git, artist:r.artist, path:r.path}));
      this.works = ARTISTS.map(name => name === "Muse" ? museSketches() : records.filter(w=>w.artist===name));
      const credit = create("p","",data.attribution+" ");
      credit.append(link("ASAP scores",data.dataset+"/tree/"+data.revision),document.createTextNode(" · "),
        link("CC BY-NC-SA 4.0",data.license));
      this.method.append(credit);
      this.status.textContent = "";
      try {
        const saved = browserStorage()?.getItem(STORE);
        if (saved) {
          const works = readPack(JSON.parse(saved));
          this.install(0,works);
          this.status.textContent = "Loaded your saved scores on this device.";
        }
      } catch { this.status.textContent = "Could not read this device’s saved scores. They are unchanged."; }
    } catch (error) {
      this.status.textContent = error.message + " ";
      this.status.append(button("Retry","Try loading the built-in scores again.",()=>this.load()));
    }
    this.shell.inert = false;
    this.renderChoices();
    this.refresh();
  }
  choose(index) {
    if (this.busy) return;
    this.target = index;
    this.file.click();
  }
  useOpen() {
    try {
      const work = this.getOpen();
      if (!work) throw new Error("Open a piece in Visualizer first, or wait until its analysis finishes.");
      this.install(0,[work]);
      this.status.textContent = "Added " + work.title + " under Me.";
    } catch (error) { this.status.textContent = error.message; }
  }
  async addFiles(index,files) {
    if (this.busy) return;
    this.busy = true;
    this.shell.setAttribute("aria-busy","true");
    this.file.disabled = true;
    const added = [], errors = [];
    for (const file of files) {
      this.status.textContent = "Analyzing " + file.name + " locally for " + ARTISTS[index] + "…";
      try { added.push(...await importFile(file)); }
      catch (error) { errors.push(file.name + " — " + error.message); }
    }
    this.busy = false;
    this.file.disabled = false;
    this.shell.removeAttribute("aria-busy");
    if (added.length) this.install(index,added);
    this.status.textContent = (added.length ? "Loaded " + added.length + " for " + ARTISTS[index] + ". " : "") + errors.join(" ");
  }
  install(index, works) {
    const catalog = new Map(this.personal[index].map(w=>[w.sourceId,w]));
    for (const work of works) catalog.set(work.sourceId,work);
    this.personal[index] = [...catalog.values()];
    this.selected[index] = works.length > 1 ? "*" : works[0].sourceId;
    const other = this.pair.find(i=>i !== index && this.group(i).length) ?? (index === 1 ? 2 : 1);
    this.pair = [index,other];
    this.renderChoices();
    this.refresh();
  }
  all(index) { return this.personal[index].length ? this.personal[index] : this.works[index]; }
  group(index) {
    const id = this.selected[index], all = this.all(index);
    if (id === "*") return all;
    const item = [...this.personal[index],...this.works[index]].find(w=>w.sourceId===id) ?? all[0];
    return item ? [item] : [];
  }
  remember() {
    try {
      const saved = this.personal[0].filter(scoreOnly).map(w=>asScore(w.title,w,w.notes));
      const storage = browserStorage();
      if (!storage || !saved.length) throw new Error("No storage or eligible scores.");
      const pack = {format:PACK,works:saved};
      readPack(pack);
      storage.setItem(STORE,JSON.stringify(pack));
      this.status.textContent = "Saved " + saved.length + " score(s) with playback notes on this device. Workspace backups include these notes. Audio stays in this tab only.";
    } catch (error) { this.status.textContent = "Could not save on this device. " + error.message; }
  }
  clear(index) {
    if (index === 0) {
      try { browserStorage()?.removeItem(STORE); }
      catch { this.status.textContent = "Unable to remove saved notes from this device."; return; }
    }
    this.personal[index] = [];
    this.selected[index] = "";
    this.status.textContent = "Cleared imported choices for " + ARTISTS[index] + ". Original files remain unchanged.";
    this.renderChoices();
    this.refresh();
  }
  renderChoices() {
    this.picks.replaceChildren();
    ARTISTS.forEach((artist,i) => {
      const card = create("div","al-pick");
      const head = create("div","al-pick-head");
      const group = this.group(i), custom = this.personal[i], all = this.all(i);
      const caption = group.length ? [...new Set(group.map(kindLabel))].join(" + ") : "Your files";
      const title = create("strong","",artist);
      head.append(title,create("small","",caption));
      if (i !== 0 && group.length) {
        const add = button("+","Add files for " + artist,()=>this.choose(i),"al-add");
        add.setAttribute("aria-label","Add files for "+artist);
        head.append(add);
      }
      if (custom.length) {
        const clear = button("×","Clear all files added here" + (i === 0 ? " and any saved Me pack on this device." : "."),()=>this.clear(i),"al-add");
        clear.setAttribute("aria-label","Clear imports for "+artist);
        head.append(clear);
      }
      card.append(head);
      if (group.length) {
        const select = create("select");
        select.setAttribute("aria-label","Music for "+artist);
        if (all.length > 1) select.append(option("*",custom.length ? "All imported works ("+all.length+")" : "All works ("+all.length+")"));
        const ids = new Set();
        for (const w of [...custom,...this.works[i]]) {
          if (ids.has(w.sourceId)) continue;
          ids.add(w.sourceId);
          select.append(option(w.sourceId,w.title));
        }
        select.value = group.length > 1 ? "*" : group[0].sourceId;
        select.title = group.map(w=>w.title).join(" · ");
        select.onchange = () => {
          this.selected[i] = select.value;
          if (!this.pair.includes(i)) this.pair = [this.pair[0],i];
          this.renderChoices();
          this.refresh();
          this.picks.querySelectorAll(".al-pick")[i].querySelector("select").focus({preventScroll:true});
        };
        card.append(select);
      } else if (i !== 0) {
        card.append(button("Choose a file","Add music for "+artist,()=>this.choose(i),"al-empty"));
      }
      if (i === 0) card.append(this.myActions);
      this.picks.append(card);
    });
    this.switches.replaceChildren();
    for (const [many,title,hint] of [[false,"Single works","Select one piece per artist."],[true,"All works","Average across all supported pairs of pieces for each artist."]]) {
      const toggle = button(title,hint,()=>{
        this.selected = ARTISTS.map((_,i)=> many ? "*" : (this.selected[i] === "*" ? "" : this.selected[i]));
        this.renderChoices();
        this.refresh();
      });
      const lengths = ARTISTS.map((_,i)=>this.group(i).length);
      toggle.setAttribute("aria-pressed",many ? lengths.every((n,i)=>n===this.all(i).length && this.selected[i]==="*") : lengths.every(n=>n<=1));
      this.switches.append(toggle);
    }
    if (this.personal[0].some(scoreOnly)) this.switches.append(button("Remember my scores","Store my score analysis and playback notes in this browser until cleared.",()=>this.remember()));
  }
  refresh() {
    this.preview.stop();
    this.pairIndex = 0;
    this.groups = ARTISTS.map((_,i)=>this.group(i));
    this.cells = compareGrid(this.groups,this.feature,this.align);
    this.question.textContent = FEATURES[this.feature][1];
    for (const item of this.features.children) item.setAttribute("aria-pressed",item.dataset.feature===this.feature);
    this.alignBox.parentElement.hidden = !canShift(this.feature);
    const [i,j] = this.pair;
    if (!this.cells[i][j]) {
      const first = this.cells.findIndex(row=>row.some(Boolean));
      const row = this.cells[i].some(Boolean) ? i : first;
      if (row >= 0) this.pair = [row,bestMatches(this.cells[row])[0].index];
    }
    this.drawGrid();
    this.inspect();
  }
  drawGrid() {
    const table = create("table");
    table.setAttribute("aria-label",FEATURES[this.feature][0]+" distances between artists");
    const headings = create("tr");
    headings.append(create("th"));
    for (const [j,short] of SHORT.entries()) {
      const th = create("th","",short);
      th.scope = "col";
      th.title = ARTISTS[j];
      headings.append(th);
    }
    table.append(headings);
    this.cells.forEach((row,i) => {
      const tr = create("tr");
      const name = create("th","",SHORT[i]);
      name.title = ARTISTS[i]; name.scope = "row";
      tr.append(name);
      row.forEach((cell,j) => {
        const td = create("td");
        const pair = ARTISTS[i]+" and "+ARTISTS[j];
        if (cell) {
          const hint = pair+" · "+FEATURES[this.feature][0]+" distance "+num(cell.distance)+" across "+cell.pairs.length+" pair(s).";
          const item = button(num(cell.distance).replace(/^0\./,"."),hint,()=>{
            this.pair = [i,j];
            this.pairIndex = 0;
            this.preview.stop();
            this.inspect();
            if (window.matchMedia("(max-width: 840px)").matches) this.detail.scrollIntoView({block:"nearest"});
          },"al-cell");
          item.dataset.pair = i+"-"+j;
          item.setAttribute("aria-label",hint);
          item.style.setProperty("--heat",.075+.48*(1-cell.distance)**3);
          td.append(item);
        } else {
          td.textContent = i===j ? "·" : "—";
          td.title = i===j ? "Same artist." : !this.groups[i].length || !this.groups[j].length ?
            "Add music for both artists to compare them." : "This feature requires more evidence. Try a score or choose Note mix.";
        }
        tr.append(td);
      });
      table.append(tr);
    });
    this.grid.replaceChildren(table);
  }
  inspect() {
    const [i,j] = this.pair, cell = this.cells[i][j];
    for (const item of this.grid.querySelectorAll("button")) {
      const active = item.dataset.pair === i+"-"+j || item.dataset.pair === j+"-"+i;
      item.setAttribute("aria-pressed",active);
    }
    this.nearest.replaceChildren();
    const row = this.cells[0].some(Boolean) ? 0 : i;
    for (const {index,distance} of bestMatches(this.cells[row])) {
      const item = button("Closest to "+ARTISTS[row]+" · "+ARTISTS[index]+"   "+num(distance),
        "Show the closest comparison for this feature.",()=>{
          this.preview.stop();
          this.pair = [row,index];
          this.pairIndex = 0;
          this.inspect();
        });
      this.nearest.append(item);
    }
    this.detail.replaceChildren();
    if (!cell) {
      this.detail.append(create("p","","Choose works with evidence for this feature. Note mix works with scores, audio and chord sketches."));
      return;
    }
    const pair = cell.pairs[this.pairIndex];
    const head = create("div","al-pair-head");
    head.append(create("h2","",ARTISTS[i]+" & "+ARTISTS[j]),create("strong","",num(cell.distance)));
    this.detail.append(head);
    if (cell.total > 1) {
      const select = create("select","al-pair-select");
      select.setAttribute("aria-label","Inspect an individual work pair, closest first");
      cell.pairs.forEach((p,k)=>select.append(option(k,num(p.distance)+" · "+p.a.title+" / "+p.b.title)));
      select.value = this.pairIndex;
      select.onchange = () => {
        this.preview.stop();
        this.pairIndex = Number(select.value);
        this.inspect();
        this.detail.querySelector("select").focus({preventScroll:true});
      };
      this.detail.append(create("p","","Mean of "+cell.pairs.length+" of "+cell.total+" pairs · Inspect a pair below, closest first."),select);
    }
    this.playButtons = [];
    for (const [side,work,idx] of [["a",pair.a,i],["b",pair.b,j]]) {
      const line = create("div","al-track al-"+side);
      const copy = create("div");
      copy.append(create("strong","",work.title),create("small","",ARTISTS[idx]+" · "+kindLabel(work)+
        (work.line ? " · "+work.line.replaceAll(" "," → ") : Number.isSafeInteger(work.counts?.notes) ? " · "+work.counts.notes.toLocaleString()+" notes" : "")));
      line.append(copy);
      if (canPlay(work)) {
        const play = button("▶ Play","Hear up to 18 seconds from the opening in its original key.",()=>{
          this.stopOther();
          this.preview.toggle(work);
        });
        play.setAttribute("aria-label","Play "+work.title);
        line.append(play);
        this.playButtons.push([play,work]);
      }
      if (work.git || work.file) {
        const open = button("View","Load this work in the full visualizer.",async()=>{
          this.preview.stop();
          try {
            const file = work.file || new File([await readReference(work)],work.artist+" · "+work.title+".mid",{type:"audio/midi"});
            if (!this.shell.hidden && open.isConnected) this.openFile(file,work.git?"piano-"+work.git:null);
          } catch (error) { this.playMessage.textContent = error.message; }
        });
        open.setAttribute("aria-label","View "+work.title+" in visualizer");
        line.append(open);
      }
      this.detail.append(line);
    }
    this.playMessage = create("small","al-play-msg");
    this.playMessage.setAttribute("role","status");
    let copy = "Play previews the opening. Bars show each work’s share.";
    if (canShift(this.feature)) copy += this.align ?
      " For the chart, shift "+ARTISTS[j]+" by "+(pair.shift > 0 ? "+" : "")+pair.shift+" semitones." : " Original pitches.";
    if (pair.a.kind === "sketch" || pair.b.kind === "sketch") copy += " The sketch models equal-length chords only.";
    this.detail.append(this.playMessage, create("p","",copy));
    const sorted = [...pair.bins].sort((a,b)=>b.delta-a.delta);
    const top = sorted[0];
    const lead = top.delta < .00001 ? "The two distributions match at this precision." :
      "Largest gap · "+top.label+" accounts for "+pct(top.left)+" for "+ARTISTS[i]+" and "+pct(top.right)+" for "+ARTISTS[j]+".";
    this.detail.append(create("div","al-insight",lead));
    const chart = create("div","al-chart");
    const maximum = Math.max(...pair.bins.flatMap(b=>[b.left,b.right]));
    const bins = pair.bins.length > 12 ? sorted.slice(0,8) : pair.bins;
    if (pair.bins.length > 12) this.detail.append(create("small","","Showing the eight largest gaps. All bins count toward distance."));
    for (const bin of bins) {
      const line = create("div","al-bin");
      line.title = bin.label + " · " + ARTISTS[i]+" "+pct(bin.left)+" · "+ARTISTS[j]+" "+pct(bin.right);
      const bars = create("div","al-bars");
      for (const [side,share] of [["a",bin.left],["b",bin.right]]) {
        const bar = create("div","al-"+side);
        bar.style.width = 100*share/maximum+"%";
        bars.append(bar);
      }
      line.append(create("span","",bin.label),bars,create("span","al-a",pct(bin.left)),create("span","al-b",pct(bin.right)));
      chart.append(line);
    }
    this.detail.append(chart);
  }
  updatePlaying(message) {
    for (const [btn,work] of this.playButtons || []) {
      const playing = this.preview.playing === work;
      btn.textContent = playing ? "■ Stop" : "▶ Play";
      btn.setAttribute("aria-label",(playing?"Stop ":"Play ")+work.title);
    }
    if (this.playMessage) this.playMessage.textContent = message || (this.preview.playing ?
      (this.preview.playing.kind==="audio" ? "Local audio" : "Synthesized preview")+" · "+this.preview.playing.title : "");
  }
}

export function currentArtistWork(app) {
  const score = app.scoreExplorer.current;
  const track = app.visualizer.currentTrack;
  const file = app.visualizer.currentLocalFile;
  if (score) {
    const events = app.sourceEvidence?.sourceId === score.scoreDescriptor.sourceId ? app.sourceEvidence.events : app.scoreExplorer.analysis?.hir?.events;
    return { ...asScore(score.title,score.scoreDescriptor,events && playbackNotes(events)),
      file: track?.local && !app.scoreExplorer.audioTitle ? file : null };
  }
  if (app.artistAudio?.sourceId === app.visualizer.audioSourceId && file && app.artistAudio) return {...app.artistAudio,file};
  return null;
}
