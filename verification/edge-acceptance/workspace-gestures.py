from pathlib import Path
import os,sys,json
d=Path(__file__).resolve().parent
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.webkit.launch()
    for w,h in [(2560,720),(1280,360)]:
        pg=b.new_page(viewport={'width':w,'height':h})
        pg.set_content('''<style>*{box-sizing:border-box}body{margin:0}.scroller{height:85vh;width:35vw;overflow:auto}pre{width:90%;height:24vh;overflow:auto}textarea{height:34vh;width:30vw}#spacer{height:125vh}</style><main class="scroller"><pre><code></code></pre><textarea></textarea><button id="tapme">Click</button><div id="spacer"></div></main>''')
        pg.add_script_tag(path=d.parents[1]/'ui/touch-scroll.js')
        pg.evaluate('''()=>{const ed=document.querySelector('textarea');ed.value=Array.from({length:100},(_,i)=>'Line '+i).join('\n');ed.setSelectionRange(2,4);document.querySelector('code').textContent='0123456789'.repeat(140);window.acceptClicks=0;document.querySelector('#tapme').onclick=()=>acceptClicks++}'''.replace("join('\n')","join('\\n')"))
        def drag(sel,axis,sign=-1):
            box=pg.locator(sel).bounding_box()
            x=box['x']+box['width']*.62;y=box['y']+box['height']*.68
            pg.mouse.move(x,y);pg.mouse.down()
            pg.mouse.move(x+(sign*box['width']*.48 if axis=='x' else 0),y+(sign*box['height']*.48 if axis=='y' else 0),steps=9)
            pg.mouse.up();pg.wait_for_timeout(150)
        drag('pre','x');assert pg.locator('pre').evaluate('e=>e.scrollLeft')>50
        assert pg.locator('main').evaluate('e=>e.scrollTop')==0
        drag('textarea','y')
        props=pg.locator('textarea').evaluate('e=>[e.scrollTop,e.selectionStart,e.selectionEnd]')
        assert props[0]>10 and props[1:]==[2,4], props
        pg.locator('#tapme').click();assert pg.evaluate('acceptClicks')==1
        print(w,h,'horizontal code, nested editor text scrolling with selected range retained, tap',props)
        pg.close()
    b.close()
