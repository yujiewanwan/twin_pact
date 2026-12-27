def click(page,name):
    page.get_by_role('button',name=name,exact=True).first.click(timeout=8500)


def fits(page):
    assert page.evaluate('''() => document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll("dialog[open],article,main")].every(e=>e.scrollWidth<=e.clientWidth+1)''')
    assert page.evaluate('''() => [...document.querySelectorAll('button')].every(
      b=>!b.offsetHeight||(b.offsetHeight>=44&&b.offsetWidth>=44))''')


def api(page,op,**data):
    return page.evaluate("""async args=>{
      const r=await fetch('/api',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(args)});
      const json=await r.json();
      if(!r.ok)throw Error(json.error);
      return json;
    }""",dict(op=op,**data))
