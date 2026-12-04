(() => {
  'use strict';
  const open = $('stock-open');
  const dialog = $('stock-dialog');
  const files = $('stock-file');
  const rows = $('stock-rows');
  const status = $('stock-status');
  const results = $('stock-results');
  const compare = $('stock-compare');
  let references;
  let revision = 0;
  let activeWorker;
  const width = 706;
  const height = 1536;
  const pitch = 129;

  function updateEntry() {
    open.hidden = !filter.value;
  }
  document.addEventListener('flower-collection-updated', updateEntry);
  updateEntry();

  open.onclick = () => {
    if (!filter.value) return;
    $('stock-title').textContent = '比對「' + filter.value + '」的低庫存花';
    dialog.showModal();
    if (rows.children.length) showMatches();
  };

  dialog.addEventListener('close', () => {
    revision++;
    activeWorker?.terminate().catch(() => {});
    activeWorker = null;
    files.disabled = compare.disabled = false;
  });

  function addRow(tile, candidates = []) {
    const row = make('div', undefined, 'stock-row');
    const picture = tile ? make('img') : make('span');
    if (tile) {
      picture.src = tile.toDataURL();
      picture.alt = '倉庫花朵小圖';
    }
    const name = make('input');
    name.placeholder = '選花名或自行輸入';
    const list = make('datalist');
    list.id = 'stock-names-' + rows.children.length;
    list.append(...candidates.map(candidate => new Option(candidate)));
    name.setAttribute('list', list.id);
    if (candidates.length) name.value = candidates[0];
    const count = make('input');
    count.type = 'number';
    count.inputMode = 'numeric';
    count.min = '0';
    const label = make('label', '花名');
    label.append(name);
    const amount = make('label', '庫存');
    amount.append(count);
    row.append(picture, label, amount, list);
    rows.append(row);
    return count;
  }
  $('stock-add').onclick = () => addRow().focus();
  rows.addEventListener('input', showMatches);

  function crop(source, x, y, w, h, scale = 1) {
    const canvas = make('canvas');
    canvas.width = w * scale;
    canvas.height = h * scale;
    canvas.getContext('2d').drawImage(source, x, y, w, h, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function histogram(tile) {
    const {data} = tile.getContext('2d').getImageData(0, 0, tile.width, tile.height);
    const bins = new Float32Array(540);
    let total = 0;
    for (let i=0; i<data.length; i+=4) {
      const r=data[i], g=data[i+1], b=data[i+2];
      const high=Math.max(r,g,b), low=Math.min(r,g,b), delta=high-low;
      if (!high || delta/high <= 75/255 || high >= 248) continue;
      let hue = high===r ? (g-b)/delta : high===g ? 2+(b-r)/delta : 4+(r-g)/delta;
      if (hue<0) hue+=6;
      bins[Math.floor(hue*3)*30 + Math.floor(delta/high*255/256*6)*5 + Math.floor(high/256*5)]++;
      total++;
    }
    return bins.map(n => Math.sqrt(n / (total || 1)));
  }

  function suggest(tile, refs) {
    const bins = histogram(tile);
    const scores = refs.map(([name, features, warehouse]) => {
      const score = features.reduce((sum,[i,v]) => sum + bins[i]*v, 0);
      return [canonical(name), score + (warehouse && score > .78 ? .12 : 0)];
    }).sort((a,b) => b[1]-a[1]);
    return [...new Set(scores.slice(0, 16).map(([name]) => name))].slice(0, 10);
  }

  function readTiles(screen, edge) {
    const pixels = screen.getContext('2d').getImageData(0,0,screen.width,screen.height).data;
    function edgeDistance(x, y) {
      let distance=0, k=0;
      for (let dy=-4; dy<10; dy+=2) {
        for (const dx of [62,80,96,112,130]) {
          const offset = ((y+dy)*width+x+dx)*4;
          for (let channel=0; channel<3; channel++) distance += Math.abs(pixels[offset+channel]-edge[k][channel]);
          k++;
        }
      }
      return distance / (k*3);
    }
    // The warehouse grid scrolls vertically, so find its phase from card edges.
    let best = Infinity;
    let start = 0;
    for (let y=322; y<322+pitch; y++) {
      let score=0;
      for (let row=0; row<5; row++) score+=edgeDistance(0,y+row*pitch);
      if (score<best) {best=score;start=y;}
    }
    if (best/5 > 20) throw new Error('找不到鮮花倉庫格子。請使用與範例相同的直式五欄截圖。');
    const tiles = [];
    for (let y=start; y+114<=1156; y+=pitch) {
      for (let col=0; col<5; col++) {
        const x=col*pitch;
        if (edgeDistance(x,y)>38) continue;
        const flower = crop(screen,x+51,y+15,86,79);
        const {data} = flower.getContext('2d').getImageData(0,0,86,79);
        // Empty slots have a uniform beige background.
        const color = [data[0],data[1],data[2]];
        let contrast = 0;
        for (let i=0; i<data.length; i+=4) {
          if (Math.abs(data[i]-color[0])+Math.abs(data[i+1]-color[1])+Math.abs(data[i+2]-color[2])>45) contrast++;
        }
        if (contrast < 100) continue;
        tiles.push({
          image:crop(screen,x+38,y,114,114),
          flower,
          number:crop(screen,x+99,y+82,42,25,4),
        });
      }
    }
    return tiles;
  }

  files.onchange = async () => {
    const file=files.files[0];
    if (!file) return;
    const current=++revision;
    files.disabled=compare.disabled=true;
    rows.replaceChildren();
    results.replaceChildren();
    status.textContent='正在讀取倉庫截圖…';
    const url=URL.createObjectURL(file);
    let worker;
    let timer;
    let stopped=false;
    try {
      const image=new Image();
      image.src=url;
      await image.decode();
      if (Math.abs(image.naturalWidth/image.naturalHeight-width/height)>.025) {
        throw new Error('請上傳完整的直式倉庫截圖。');
      }
      references ??= fetch('./stock-refs.json?v=1').then(response => {
        if (!response.ok) throw new Error('無法載入花名參考資料。');
        return response.json();
      }).catch(error => {references=null;throw error;});
      const refs=await references;
      if (current!==revision) return;
      const screen=make('canvas');
      screen.width=width;
      // Grid cells scale with the screen width. Preserve their proportions on taller phones.
      screen.height=Math.round(image.naturalHeight*width/image.naturalWidth);
      screen.getContext('2d').drawImage(image,0,0,screen.width,screen.height);
      const tiles=readTiles(screen,refs.edge);
      if (!tiles.length) throw new Error('截圖中沒有完整的花朵格子。');
      const inputs=tiles.map(tile => addRow(tile.image,suggest(tile.flower,refs.flowers)));
      showMatches();
      compare.disabled=false;
      status.textContent='正在辨識庫存。未確認的花已列在結果中。';
      await Promise.race([(async () => {
        const api=await loadOCR();
        if (stopped || current!==revision) return;
        worker=await api.createWorker('eng',1,{
          workerPath:'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
        });
        if (stopped || current!==revision) {
          await worker.terminate();
          worker=null;
          return;
        }
        activeWorker=worker;
        await worker.setParameters({tessedit_pageseg_mode:'7',tessedit_char_whitelist:'0123456789'});
        for (const [i,tile] of tiles.entries()) {
          if (stopped || current!==revision) return;
          const {data}=await worker.recognize(tile.number);
          const count=data.text.trim();
          if (current!==revision || stopped) return;
          if (data.confidence >= 65 && /^\d+$/.test(count) && !inputs[i].value) inputs[i].value=count;
        }
      })(),new Promise((_,reject) => {timer=setTimeout(() => reject(new Error('庫存辨識逾時，請依小圖補填數字。')),90000);})]);
      if (current===revision) status.textContent='請核對候選花名。庫存空白時仍會列在結果中。';
    } catch (error) {
      if (current===revision) status.textContent=rows.children.length
        ? '庫存未辨識完成，仍可查看庫存未確認的花。' : error.message;
    } finally {
      stopped=true;
      clearTimeout(timer);
      URL.revokeObjectURL(url);
      if (worker && activeWorker===worker) {
        activeWorker=null;
        worker.terminate().catch(() => {});
      }
      if (current===revision) {
        files.disabled=compare.disabled=false;
        if (rows.children.length) showMatches();
      }
    }
  };

  compare.onclick = showMatches;
  function showMatches() {
    const selected=filter.value;
    if (!selected) return;
    if (!rows.children.length) {
      results.replaceChildren(make('p','目前沒有可比對的格子。請重新上傳截圖或手動補一筆。'));
      return;
    }
    const counts=new Map();
    let skipped=0;
    for (const row of rows.children) {
      const [label,quantity]=row.querySelectorAll('input');
      const name=canonical(label.value);
      if (!flowers.has(name)) {skipped++;continue;}
      if (!flowers.get(name).owners.has(selected)) continue;
      if (!counts.has(name)) counts.set(name,new Set());
      if (/^\d+$/.test(quantity.value)) {
        const amount=Number(quantity.value);
        if (Number.isSafeInteger(amount)) counts.get(name).add(amount);
      }
    }
    const matches=[...counts].map(([name, amounts]) =>
      [name, amounts.size===1 ? [...amounts][0] : null]
    ).filter(([,count]) => count===null || count<=100)
      .sort((a,b)=>(a[1] ?? Infinity)-(b[1] ?? Infinity) || a[0].localeCompare(b[0],'zh-Hant'));
    const list=make('ul');
    list.append(...matches.map(([name,count]) =>
      make('li',name+' · '+(count===null ? '庫存未確認' : '庫存 '+count))));
    results.replaceChildren(make('h3',selected+' 有的低庫存及未確認花種（'+matches.length+' 種）'),list);
    if (!matches.length) results.append(make('p','沒有符合的花。'));
    if (skipped) results.append(make('p',skipped+' 筆花名尚未對上圖鑑。'));
  }
})();
