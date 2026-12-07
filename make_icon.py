from pathlib import Path
from PIL import Image, ImageDraw

image=Image.new('RGBA',(256,256),(0,0,0,0))
draw=ImageDraw.Draw(image)
draw.rounded_rectangle((4,4,252,252),radius=56,fill='#7ce0b8')
ink='#103e32'
draw.polygon([(128,43),(202,83),(128,124),(54,83)],fill='#8de8c5')
draw.polygon([(54,83),(128,124),(128,207),(54,165)],fill='#65cda5')
draw.polygon([(128,124),(202,83),(202,165),(128,207)],fill='#57be97')
draw.line([(128,43),(202,83),(202,165),(128,207),(54,165),(54,83),(128,43)],fill=ink,width=9,joint='curve')
draw.line([(54,83),(128,124),(202,83)],fill=ink,width=8,joint='curve')
draw.line([(128,124),(128,207)],fill=ink,width=8)
draw.line([(92,63),(166,104),(166,134)],fill=ink,width=7,joint='curve')
image.save(Path(__file__).with_name('app.ico'),sizes=[(16,16),(24,24),(32,32),(48,48),(64,64),(128,128),(256,256)])
