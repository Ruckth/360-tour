(function(){
  document.documentElement.classList.add('js');
  // Tabs (WAI-ARIA APG: automatic activation, roving tabindex).
  var tabs=[].slice.call(document.querySelectorAll('[role=tab]'));
  function select(tab,focus){
    tabs.forEach(function(t){
      var on=t===tab;
      t.setAttribute('aria-selected',on?'true':'false');
      t.tabIndex=on?0:-1;
      document.getElementById(t.getAttribute('aria-controls')).hidden=!on;
    });
    if(focus)tab.focus();
  }
  tabs.forEach(function(tab,i){
    tab.addEventListener('click',function(){select(tab,false);});
    tab.addEventListener('keydown',function(e){
      var n=null;
      if(e.key==='ArrowRight'||e.key==='ArrowDown')n=tabs[(i+1)%tabs.length];
      else if(e.key==='ArrowLeft'||e.key==='ArrowUp')n=tabs[(i-1+tabs.length)%tabs.length];
      else if(e.key==='Home')n=tabs[0];
      else if(e.key==='End')n=tabs[tabs.length-1];
      if(n){e.preventDefault();select(n,true);}
    });
  });
  if(tabs.length)select(tabs[0],false);
  // AI scenarios.
  var radios=[].slice.call(document.querySelectorAll('input[name=scen]'));
  var arts=[].slice.call(document.querySelectorAll('.scenario'));
  function show(v){arts.forEach(function(a){a.hidden=a.getAttribute('data-scen')!==v;});}
  radios.forEach(function(r){r.addEventListener('change',function(){if(r.checked)show(r.value);});});
  var checked=radios.filter(function(r){return r.checked;})[0];
  show(checked?checked.value:'faq');
  var responses = {
    tour: 'Tour preview · Bedroom at Tideglass Pool Residence.',
    review: 'Stay review · 14–16 Feb · 2 adults · THB 18,400. The guest reviews the quote before confirming a reservation.',
    dates: 'Which check-in and check-out dates would you like me to check?',
    price: 'Illustrative quote · THB 18,400 total for two nights. A new date or party size requires a fresh quote.',
    staff: 'We’ll ask the right person at the resort to get back to you as soon as possible. Sorry for the inconvenience.'
  };
  document.querySelectorAll('[data-demo]').forEach(function(button){
    button.addEventListener('click',function(){
      var output = button.closest('[role="tabpanel"]').querySelector('.demo-result');
      output.textContent = responses[button.dataset.demo];
      if(button.dataset.demo === 'tour'){
        var photo = document.createElement('span');
        photo.className = 'room-photo';
        photo.setAttribute('role','img');
        photo.setAttribute('aria-label','Bedroom view from the villa photo collection');
        output.appendChild(photo);
      }
    });
  });
  // Copy control (clipboard may be blocked on file://).
  [].slice.call(document.querySelectorAll('[data-copy]')).forEach(function(b){
    var status=b.parentNode.querySelector('.copy-status');
    b.addEventListener('click',function(){
      var text=b.getAttribute('data-copy');
      var done=function(ok){if(status)status.textContent=ok?'Copied':'Copy blocked here; select the ID: '+text;};
      if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(text).then(function(){done(true);},function(){done(false);});}
      else done(false);
    });
  });
})();

const resortSelect = document.getElementById("callback-resort");
if (resortSelect) {
  const hours = document.getElementById("callback-hours");
  const preview = document.getElementById("callback-preview");
  const examples = { pool: "2", garden: "" };
  function showCallback() {
    const value = hours.value;
    document.getElementById("callback-name").textContent = resortSelect.selectedOptions[0].textContent;
    if (!hours.validity.valid) {
      preview.textContent = "Enter a whole number from 1 to 72, or clear the field.";
      return;
    }
    examples[resortSelect.value] = value;
    const time = value ? ", within " + value + (Number(value) === 1 ? " hour" : " hours") : "";
    preview.textContent = "We’ll ask the right person at the resort to get back to you as soon as possible" + time + ". Sorry for the inconvenience.";
  }
  resortSelect.addEventListener("change", function () {
    hours.value = examples[resortSelect.value];
    showCallback();
  });
  hours.addEventListener("input", showCallback);
}

const effortFilters = document.getElementById("effort-filters");
if (effortFilters) {
  const rows = Array.from(document.querySelectorAll("#work tbody tr"));
  const group = document.getElementById("effort-group");
  const search = document.getElementById("effort-search");
  const status = document.getElementById("effort-count");
  for (const name of new Set(rows.map(row => row.cells[0].textContent.trim()).sort())) {
    const option = document.createElement("option");
    option.value = name;
    option.textContent = name;
    group.appendChild(option);
  }
  function filterEstimates() {
    const term = search.value.trim().toLowerCase();
    let matched = 0;
    for (const row of rows) {
      const visible = (!group.value || row.cells[0].textContent.trim() === group.value)
        && row.cells[1].textContent.toLowerCase().includes(term);
      row.hidden = !visible;
      if (visible) matched++;
    }
    status.textContent = matched + " of " + rows.length + " files";
  }
  effortFilters.hidden = false;
  effortFilters.addEventListener("submit", event => event.preventDefault());
  group.addEventListener("change", filterEstimates);
  search.addEventListener("input", filterEstimates);
  filterEstimates();
}
