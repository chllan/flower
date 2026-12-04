(() => {
  'use strict';
  const open = $('stock-open');
  const dialog = $('stock-dialog');
  const files = $('stock-file');
  const rows = $('stock-rows');
  const status = $('stock-status');
  const results = $('stock-results');
  const compare = $('stock-compare');
  const editor = $('stock-edit-dialog');
  const editName = $('stock-edit-name');
  const editImage = $('stock-edit-image');
  const editCandidates = $('stock-edit-candidates');
  const publishCorrections = $('stock-publish-corrections');
  const publishStatus = $('stock-publish-status');
  const rowSamples = new WeakMap();
  const correctionKey = 'flower-stock-corrections-v1';
  let corrections;
  let editingRows = [];
  let rowId = 0;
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
    $('stock-title').textContent = '比對倉庫截圖與「' + filter.value + '」的花冊';
    dialog.showModal();
    if (rows.children.length) showMatches();
  };

  dialog.addEventListener('close', () => {
    revision++;
    activeWorker?.terminate().catch(() => {});
    activeWorker = null;
    files.disabled = compare.disabled = false;
  });

  function addRow(tile, {candidates=[], confirmed='', sample} = {}) {
    const row = make('div', undefined, 'stock-row');
    if (sample) rowSamples.set(row,sample);
    const picture = tile ? make('img') : make('span');
    if (tile) {
      picture.src = tile.toDataURL();
      picture.alt = '倉庫花朵小圖';
    }
    const name = make('input');
    name.placeholder = candidates.length && !confirmed
      ? '暫判：'+candidates[0] : '選花名或自行輸入';
    const list = make('datalist');
    list.id = 'stock-names-' + ++rowId;
    list.append(...candidates.map(candidate => new Option(candidate)));
    name.setAttribute('list', list.id);
    name.value = confirmed;
    if (sample) name.addEventListener('change', () => {
      const corrected=canonical(name.value);
      if (flowers.has(corrected)) {
        rememberCorrection(corrected,sample);
        showMatches('已加入「'+corrected+'」的待發布修正。');
      }
    });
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
  rows.addEventListener('input', () => showMatches());

  function editMatch(name, thumbnail, sourceRows) {
    editingRows=sourceRows;
    editName.value=name;
    editName.setCustomValidity('');
    editImage.hidden=!thumbnail;
    if (thumbnail) editImage.src=thumbnail;
    else editImage.removeAttribute('src');
    const suggestions=new Set(sourceRows.flatMap(row =>
      [...row.querySelectorAll('option')].map(option => option.value)
    ));
    editCandidates.parentElement.hidden=!suggestions.size;
    editCandidates.replaceChildren(new Option('選擇候選花名',''),
      ...[...suggestions].map(name => new Option(name,name)));
    for (const flowerName of flowers.keys()) suggestions.add(flowerName);
    $('stock-edit-names').replaceChildren(...[...suggestions].map(name => new Option(name)));
    $('stock-edit-note').textContent=sourceRows.length>1
      ? '這個結果合併了 '+sourceRows.length+' 格，編輯會套用到這些格子。'
      : rowSamples.has(sourceRows[0])
        ? '儲存後會加入待發布修正。管理員發布後，其他裝置也能沿用。'
        : '這裡只編輯本次比對的結果。';
    editor.showModal();
    editName.select();
  }

  editName.addEventListener('input', () => editName.setCustomValidity(''));
  editCandidates.onchange = () => {
    if (!editCandidates.value) return;
    editName.value=editCandidates.value;
    editName.setCustomValidity('');
  };
  $('stock-edit-form').onsubmit = event => {
    event.preventDefault();
    const name=canonical(editName.value);
    if (!flowers.has(name)) {
      editName.setCustomValidity('找不到這個花名，請輸入圖鑑中的名稱。');
      editName.reportValidity();
      return;
    }
    for (const row of editingRows) row.querySelector('input').value=name;
    const sample=editingRows.length===1 ? rowSamples.get(editingRows[0]) : undefined;
    if (sample) rememberCorrection(name,sample);
    editor.close();
    const message=flowers.get(name).owners.has(filter.value)
      ? '花名已更正為「'+name+'」。'
      : '已更正為「'+name+'」。這位好友的花冊沒有這朵花，因此已移出結果。';
    showMatches(message+(sample ? ' 已加入待發布修正。' : ''));
  };
  $('stock-edit-remove').onclick = () => {
    for (const row of editingRows) row.remove();
    editor.close();
    showMatches('已從這次比對移除。');
  };
  $('stock-edit-cancel').onclick = () => editor.close();

  function crop(source, x, y, w, h, scale = 1) {
    const canvas = make('canvas');
    canvas.width = w * scale;
    canvas.height = h * scale;
    canvas.getContext('2d').drawImage(source, x, y, w, h, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  const thumbnailSize=36;
  const sampleGrid=12;

  function sampleCoordinates() {
    const points=[];
    for (let row=0;row<sampleGrid;row++) {
      for (let col=0;col<sampleGrid;col++) {
        // Ignore the lower-right corner where the warehouse draws the count.
        if (row>=8 && col>=8) continue;
        points.push([(col+.5)/sampleGrid,(row+.5)/sampleGrid]);
      }
    }
    return points;
  }

  const samplePoints=sampleCoordinates();
  const warehouseOffsets=samplePoints.map(([x,y]) =>
    (Math.floor((.12+y*.76)*thumbnailSize)*thumbnailSize+
      Math.floor((.12+x*.76)*thumbnailSize))*3
  );

  function readCorrections() {
    try {
      const saved=JSON.parse(localStorage.getItem(correctionKey));
      if (Array.isArray(saved)) {
        return saved.slice(0,120).filter(entry => Array.isArray(entry) &&
          typeof entry[0]==='string' && entry[0].trim() && entry[0].length<=80 &&
          (entry[1]==='' || flowerGradeOrder.has(entry[1])) &&
          typeof entry[2]==='string' && /^[A-Za-z0-9+/]{512}$/.test(entry[2]))
          .map(([name,grade,data]) => [name,grade,atob(data)]);
      }
    } catch { /* Recognition is still available when browser storage is disabled. */ }
    return [];
  }

  function correctionDistance(sample, reference) {
    let difference=0;
    for (let i=0;i<sample.length;i++) {
      difference+=Math.abs(sample.charCodeAt(i)-reference.charCodeAt(i));
    }
    return difference/sample.length;
  }

  function distinctCorrections(previous, newest) {
    return previous.filter(([,grade,reference]) => !newest.some(([,newGrade,sample]) =>
      (!grade || !newGrade || grade===newGrade) && correctionDistance(sample,reference)<=5
    ));
  }

  function encodeCorrections(entries) {
    return entries.map(([label,grade,colors]) => [label,grade,btoa(colors)]);
  }

  function persistCorrections() {
    try {
      localStorage.setItem(correctionKey,JSON.stringify(encodeCorrections(corrections)));
    } catch { /* Keep the pending corrections in this tab if browser storage is blocked. */ }
  }

  function updateCorrectionButton() {
    corrections ??= readCorrections();
    publishCorrections.hidden=!adminToken || !corrections.length;
    publishCorrections.textContent='發布辨識修正（'+corrections.length+'）';
  }

  function rememberCorrection(name, {grade,colors}) {
    corrections ??= readCorrections();
    const newest=[[name,grade,colors]];
    corrections=[...newest,...distinctCorrections(corrections,newest)].slice(0,120);
    persistCorrections();
    updateCorrectionButton();
  }

  document.addEventListener('flower-admin-updated', updateCorrectionButton);
  updateCorrectionButton();
  publishCorrections.onclick = async () => {
    if (!adminToken || publishCorrections.disabled || !corrections.length) return;
    const pending=[...corrections];
    const published=new Set(pending);
    publishCorrections.disabled=true;
    publishStatus.hidden=false;
    publishStatus.textContent='正在發布辨識修正…';
    try {
      await publishRecords([], {mergeStockCorrections: existing => {
        const decoded=existing.map(([name,grade,data]) => [name,grade,atob(data)]);
        return encodeCorrections([...pending,...distinctCorrections(decoded,pending)].slice(0,500));
      }});
      corrections=corrections.filter(entry => !published.has(entry));
      persistCorrections();
      publishStatus.textContent='辨識修正已發布，其他裝置載入最新共用資料後即可使用。';
    } catch (error) {
      publishStatus.textContent=error.message || '發布失敗，待發布的修正已保留。';
    } finally {
      publishCorrections.disabled=false;
      updateCorrectionButton();
    }
  };

  let loadedSharedCorrections;
  let decodedSharedCorrections=[];
  function rememberedFlower({grade,colors}) {
    corrections ??= readCorrections();
    if (loadedSharedCorrections!==sharedData.stockCorrections) {
      loadedSharedCorrections=sharedData.stockCorrections;
      decodedSharedCorrections=loadedSharedCorrections.map(([name,rank,data]) => [name,rank,atob(data)]);
    }
    return closestCorrection(corrections,grade,colors) || closestCorrection(decodedSharedCorrections,grade,colors);
  }

  function closestCorrection(entries, grade, colors) {
    const distances=new Map();
    for (const [label,referenceGrade,reference] of entries) {
      const name=canonical(label);
      if (!flowers.has(name) || (grade && referenceGrade && grade!==referenceGrade)) continue;
      const distance=correctionDistance(colors,reference);
      distances.set(name,Math.min(distance,distances.get(name) ?? Infinity));
    }
    const [first,second]=[...distances].sort((a,b) => a[1]-b[1]);
    return first && first[1]<=9 && (second?.[1] ?? Infinity)-first[1]>=3 ? first[0] : '';
  }
  const templateOffsets=[];
  // The two screens position and scale the same flower slightly differently.
  for (const size of [.68,.76,.84,.92]) {
    for (const centerX of [.46,.5,.54]) {
      for (const centerY of [.46,.51,.56]) {
        templateOffsets.push(samplePoints.map(([x,y]) =>
          Math.floor((centerY+(y-.5)*size)*thumbnailSize)*thumbnailSize*3+
          Math.floor((centerX+(x-.5)*size)*thumbnailSize)*3
        ));
      }
    }
  }

  function warehouseGrade(pixels) {
    // Look at both top corners inside the frame, away from the flower and count.
    const cornerGrades=[6,25].map(left => {
      const votes=new Map();
      for (let y=5;y<=8;y++) {
        for (let x=left;x<left+5;x++) {
          const i=(y*thumbnailSize+x)*4;
          const [r,g,b]=[pixels[i],pixels[i+1],pixels[i+2]];
          let grade='';
          if (g>=195 && r>=150 && g-r>=12 && g-b>=18) grade='凡品';
          else if (b>=230 && g-r>=15 && b-g>=9) grade='普通';
          else if (b>=235 && r-g>=10 && b-r>=15) grade='珍品';
          else if (r>=235 && r-g>=25 && g-b>=28) grade='華品';
          if (grade) votes.set(grade,(votes.get(grade) ?? 0)+1);
        }
      }
      return [...votes].find(([,count]) => count>=14)?.[0] ?? '';
    });
    return cornerGrades[0]===cornerGrades[1] ? cornerGrades[0] : '';
  }

  function thumbnailDistance(samples, offsets, reference, limit=Infinity) {
    let distance=0;
    for (let i=0;i<samples.length && distance<limit;i++) {
      const {r,g,b,chroma,weight}=samples[i];
      const offset=offsets[i];
      const red=reference.charCodeAt(offset);
      const green=reference.charCodeAt(offset+1);
      const blue=reference.charCodeAt(offset+2);
      const spread=Math.max(red,green,blue)-Math.min(red,green,blue);
      distance+=weight*(.8/3*(Math.abs(r-red)+Math.abs(g-green)+Math.abs(b-blue))+.2*Math.abs(chroma-spread));
    }
    return distance;
  }

  function suggest(tile, {thumbnails,warehouse}) {
    const thumbnail=crop(tile,0,0,tile.width,tile.height,thumbnailSize/tile.width);
    const pixels=thumbnail.getContext('2d').getImageData(0,0,thumbnailSize,thumbnailSize).data;
    const grade=warehouseGrade(pixels);
    const samples=warehouseOffsets.map(offset => {
      const i=offset/3*4;
      const [r,g,b]=[pixels[i],pixels[i+1],pixels[i+2]];
      const low=Math.min(r,g,b);
      const chroma=Math.max(r,g,b)-low;
      return {r,g,b,chroma,weight:1+1.5*(chroma>39)+(low<170)};
    });
    const sample={grade,colors:samples.map(({r,g,b}) => String.fromCharCode(r,g,b)).join('')};
    const remembered=rememberedFlower(sample);
    const totalWeight=samples.reduce((sum,sample) => sum+sample.weight,0);
    const score=distance => distance/totalWeight*100/255;
    const scores=new Map();
    for (const [label,reference] of thumbnails) {
      const name=canonical(label);
      const flower=flowers.get(name);
      if (!flower) continue;
      let best=Infinity;
      for (const offsets of templateOffsets) {
        best=Math.min(best,thumbnailDistance(samples,offsets,reference,best));
      }
      // Color is a ranking clue. Keep a close visual match available for review
      // if the catalog grade is missing, different, or the border is misread.
      const penalty=grade && flower.grade!==grade ? (flower.grade ? 4 : 1) : 0;
      scores.set(name,Math.min(scores.get(name) ?? Infinity,score(best)+penalty));
    }
    const verifiedNames=new Set();
    for (const [label,verifiedGrade,reference] of warehouse) {
      const name=canonical(label);
      const flower=flowers.get(name);
      if (!flower || grade!==verifiedGrade || (flower.grade && flower.grade!==verifiedGrade)) continue;
      const distance=score(thumbnailDistance(samples,warehouseOffsets,reference));
      if (distance<=3.5) {
        verifiedNames.add(name);
        scores.set(name,Math.min(scores.get(name) ?? Infinity,distance));
      }
    }
    const ranked=[...scores].sort((a,b) => a[1]-b[1]);
    const [first,second]=ranked;
    // A candidate needs both a close match and a clear lead over other names.
    const confident=first?.[1]<=9 && second?.[1]-first[1]>=1.8;
    const gradeMatches=!grade || flowers.get(first?.[0])?.grade===grade;
    const automatic=first && ((confident && gradeMatches) ||
      (verifiedNames.has(first[0]) && (second?.[1] ?? Infinity)-first[1]>=1.8)) ? first[0] : '';
    const confirmed=remembered || automatic;
    const candidates=[...new Set([remembered,...ranked.map(([name]) => name)].filter(Boolean))].slice(0,10);
    return {confirmed,candidates,sample};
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
    const useFrameContrast=best/5>20;
    if (useFrameContrast) {
      // The thin dark rim stays visible when the interior differs from the
      // reference screenshot. Confirm the outline across the repeated grid.
      function scanline(x,y) {
        let brightness=0;
        for (const dx of [66,80,94,108,122]) {
          brightness+=pixels[(y*width+x+dx)*4+1];
        }
        return brightness/5;
      }
      function rimContrast(x,y) {
        const rim=Math.min(scanline(x,y-1),scanline(x,y),scanline(x,y+1));
        return Math.min(scanline(x,y-3),scanline(x,y+3))-rim;
      }
      let strongest=0;
      for (let y=322;y<322+pitch;y++) {
        let supportedRows=0;
        let score=0;
        for (let top=y;top+114<=1156;top+=pitch) {
          const strengths=[0,1,2,3,4].map(col => rimContrast(col*pitch,top)).sort((a,b) => a-b);
          const typical=strengths[2];
          if (typical>=30) {
            supportedRows++;
            score+=typical;
          }
        }
        if (supportedRows>=3 && score>strongest) {
          strongest=score;
          start=y;
        }
      }
      if (!strongest) throw new Error('找不到鮮花倉庫格子。請上傳遊戲中「倉庫 → 鮮花」的完整直式截圖。');
    }
    const tiles = [];
    for (let y=start; y+114<=1156; y+=pitch) {
      for (let col=0; col<5; col++) {
        const x=col*pitch;
        if (!useFrameContrast && edgeDistance(x,y)>38) continue;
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
      references ??= fetch('./stock-refs.json?v=4').then(response => {
        if (!response.ok) throw new Error('無法載入花名參考資料。');
        return response.json();
      }).then(({edge,thumbnails,warehouse}) => {
        if (!Array.isArray(thumbnails) || !Array.isArray(warehouse)) throw new Error('花名參考資料版本不符，請重新整理後再試。');
        return {
          edge,
          thumbnails:thumbnails.map(([name,data]) => [name,atob(data)]),
          warehouse:warehouse.map(([name,grade,data]) => [name,grade,atob(data)]),
        };
      }).catch(error => {references=null;throw error;});
      const refs=await references;
      await initialSharedLoad;
      if (current!==revision) return;
      const screen=make('canvas');
      screen.width=width;
      // Grid cells scale with the screen width. Preserve their proportions on taller phones.
      screen.height=Math.round(image.naturalHeight*width/image.naturalWidth);
      screen.getContext('2d').drawImage(image,0,0,screen.width,screen.height);
      const tiles=readTiles(screen,refs.edge);
      if (!tiles.length) throw new Error('截圖中沒有完整的花朵格子。');
      const inputs=tiles.map(tile => addRow(tile.image,suggest(tile.image,refs)));
      showMatches();
      dialog.scrollTop=0;
      compare.disabled=false;
      status.textContent='已讀取 '+tiles.length+' 格，正在辨識庫存。你可以先核對暫判花名。';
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
      if (current===revision) status.textContent='已讀取 '+tiles.length+' 格。核對暫判花名後，會自動比對好友花冊。';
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

  compare.onclick = () => {
    showMatches();
    dialog.scrollTop=0;
  };

  async function copyResults(button, summary, lines) {
    const text=[...summary,...lines].join('\n');
    const feedback=button.parentElement.nextElementSibling;
    try {
      await navigator.clipboard.writeText(text);
      feedback.textContent='已拷貝比對清單。';
    } catch {
      const field=make('textarea');
      field.readOnly=true;
      field.rows=4;
      field.value=text;
      field.setAttribute('aria-label','比對清單文字');
      feedback.textContent='請選取並拷貝下方文字。';
      feedback.append(field);
      field.focus();
      field.select();
    }
  }

  async function renderResults(summary, lines, matches, wrap) {
    const canvas=make('canvas');
    const ctx=canvas.getContext('2d');
    const width=720;
    const inset=28;
    const titleFont='bold 38px system-ui, sans-serif';
    const detailFont='28px system-ui, sans-serif';
    ctx.font=titleFont;
    const title=wrap(ctx,summary[0],width-inset*2);
    ctx.font=detailFont;
    const stats=summary.slice(1).flatMap(line => wrap(ctx,line,width-inset*2));
    const items=await Promise.all(lines.map(async (line,index) => {
      const source=matches[index]?.[2];
      let picture;
      if (source) {
        picture=new Image();
        picture.src=source;
        try { await picture.decode(); } catch { picture=null; }
      }
      const itemLines=wrap(ctx,line,width-inset*2-(picture ? 80 : 0));
      return {picture,lines:itemLines,height:Math.max(picture ? 62 : 0,itemLines.length*38)+18};
    }));
    canvas.width=width;
    canvas.height=inset*2+title.length*50+stats.length*38+16+
      items.reduce((sum,item) => sum+item.height,0);
    ctx.fillStyle='#f5f8f3';
    ctx.fillRect(0,0,width,canvas.height);
    ctx.fillStyle='#243a30';
    ctx.textBaseline='top';
    ctx.font=titleFont;
    let y=inset;
    for (const line of title) {
      ctx.fillText(line,inset,y);
      y+=50;
    }
    ctx.font=detailFont;
    for (const line of stats) {
      ctx.fillText(line,inset,y);
      y+=38;
    }
    y+=16;
    for (const item of items) {
      if (item.picture) ctx.drawImage(item.picture,inset,y,62,62);
      const x=inset+(item.picture ? 80 : 0);
      const textTop=y+Math.max(0,Math.floor(((item.picture ? 62 : 0)-item.lines.length*38)/2));
      item.lines.forEach((line,index) => ctx.fillText(line,x,textTop+index*38));
      y+=item.height;
    }
    return canvas;
  }

  function showMatches(message='') {
    const selected=filter.value;
    if (!selected) return;
    if (!rows.children.length && !message) {
      results.replaceChildren(make('p','目前沒有可比對的格子。請重新上傳截圖或手動補一筆。'));
      return;
    }
    const counts=new Map();
    const pending=[];
    for (const row of rows.children) {
      const [label,quantity]=row.querySelectorAll('input');
      const name=canonical(label.value);
      if (!flowers.has(name)) {pending.push(row);continue;}
      if (!flowers.get(name).owners.has(selected)) continue;
      if (!counts.has(name)) counts.set(name,{amounts:new Set(), thumbnail:'', sourceRows:[]});
      const match=counts.get(name);
      match.sourceRows.push(row);
      match.thumbnail ||= row.querySelector('img')?.src || '';
      if (/^\d+$/.test(quantity.value)) {
        const amount=Number(quantity.value);
        if (Number.isSafeInteger(amount)) match.amounts.add(amount);
      }
    }
    const matches=[...counts].map(([name, {amounts,thumbnail}]) =>
      [name, amounts.size===1 ? [...amounts][0] : null, thumbnail]
    ).sort((a,b)=>(a[1] ?? Infinity)-(b[1] ?? Infinity) || a[0].localeCompare(b[0],'zh-Hant'));
    const list=make('ul',undefined,'stock-matches');
    const lines=[];
    let unconfirmed=0;
    for (const [name,count,thumbnail] of matches) {
      const item=make('li');
      if (thumbnail) {
        const picture=make('img');
        picture.src=thumbnail;
        picture.alt='';
        item.append(picture);
      }
      if (count===null) unconfirmed++;
      const line=name+' · '+(count===null ? '庫存未確認' : '庫存 '+count);
      lines.push(line);
      const edit=make('button','編輯','stock-match-edit');
      edit.type='button';
      edit.setAttribute('aria-label','編輯 '+name);
      edit.onclick=() => editMatch(name,thumbnail,counts.get(name).sourceRows);
      item.append(make('span',line,'stock-match-label'),edit);
      list.append(item);
    }
    const title='截圖中「'+selected+'」有的花（'+matches.length+' 種）';
    const stats='已讀到庫存 '+(matches.length-unconfirmed)+' 種 · 庫存未確認 '+unconfirmed+' 種';
    const withSuggestions=pending.filter(row => row.querySelector('option')).length;
    const note=pending.length ? pending.length+' 格待確認，其中 '+withSuggestions+' 格有暫判花名。' : '';
    const summary=note ? [title,stats,note] : [title,stats];
    if (!matches.length) lines.push(pending.length ? '目前還沒有已確認的符合結果。' : '沒有符合的花。');
    const actions=make('div',undefined,'actions');
    const capture=make('button','截圖結果');
    const copy=make('button','拷貝清單');
    capture.type=copy.type='button';
    capture.onclick=() => document.dispatchEvent(new CustomEvent('flower-stock-capture',{detail:{
      filename:selected+'-倉庫截圖比對',
      render:wrap => renderResults(summary,lines,matches,wrap),
    }}));
    copy.onclick=() => copyResults(copy,summary,lines);
    actions.append(capture,copy);
    const feedback=make('div',message,'stock-export-status');
    feedback.setAttribute('role','status');
    const pendingOpen=results.querySelector('#stock-pending')?.open;
    results.replaceChildren(
      make('h3',title),
      make('p',stats),
      actions,
      feedback,
      list
    );
    if (!matches.length) results.append(make('p',lines[0]));
    if (pending.length) {
      const review=make('details');
      review.id='stock-pending';
      review.open=pendingOpen ?? true;
      const pendingList=make('ul',undefined,'stock-matches');
      for (const [index,row] of pending.entries()) {
        const [label,quantity]=row.querySelectorAll('input');
        const item=make('li');
        const thumbnail=row.querySelector('img')?.src;
        if (thumbnail) {
          const image=make('img');
          image.src=thumbnail;
          image.alt='';
          item.append(image);
        }
        const guess=canonical(label.value || row.querySelector('option')?.value || '');
        const guessedFlower=flowers.get(guess);
        const count=quantity.value==='' ? '庫存未確認' : '庫存 '+quantity.value;
        const text=make('span',undefined,'stock-match-label');
        text.append(make('strong',guessedFlower ? guess : '花名未辨識'));
        const ownership=guessedFlower?.owners.has(selected) ? ' · 好友花冊有這朵' : '';
        text.append(make('small',guessedFlower ? '暫判 · '+count+ownership : count,'stock-match-detail'));
        const confirm=make('button',guessedFlower ? '核對' : '填花名','stock-match-edit');
        confirm.type='button';
        confirm.setAttribute('aria-label','確認第 '+(index+1)+' 格花名');
        confirm.onclick=() => editMatch(guessedFlower ? guess : label.value,thumbnail,[row]);
        item.append(text,confirm);
        pendingList.append(item);
      }
      review.append(make('summary',note),pendingList);
      results.append(review);
    }
  }
})();
