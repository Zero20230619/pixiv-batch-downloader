from PIL import Image, ImageDraw, ImageFilter

SIZE = 512
img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
draw = ImageDraw.Draw(img)

# Vertical pixiv-blue gradient clipped to a rounded square.
grad = Image.new("RGBA", (SIZE, SIZE))
gdraw = ImageDraw.Draw(grad)
top = (0, 150, 250)
bottom = (54, 196, 255)
for y in range(SIZE):
    t = y / (SIZE - 1)
    color = tuple(round(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,)
    gdraw.line([(0, y), (SIZE, y)], fill=color)

mask = Image.new("L", (SIZE, SIZE), 0)
ImageDraw.Draw(mask).rounded_rectangle((0, 0, SIZE - 1, SIZE - 1), radius=112, fill=255)
img.paste(grad, (0, 0), mask)

# Soft inner highlight at the top.
highlight = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
ImageDraw.Draw(highlight).ellipse((-140, -300, SIZE + 140, 190), fill=(255, 255, 255, 34))
img = Image.alpha_composite(img, Image.composite(highlight, Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0)), mask))

draw = ImageDraw.Draw(img)

# White download arrow.
white = (255, 255, 255, 255)
shadow = (0, 60, 110, 45)
shadow_layer = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
sdraw = ImageDraw.Draw(shadow_layer)
sdraw.rounded_rectangle((124, 382, 388, 422), radius=20, fill=shadow)
sdraw.polygon([(150, 250), (362, 250), (256, 372)], fill=shadow)
sdraw.rounded_rectangle((232, 94, 280, 292), radius=24, fill=shadow)
shadow_layer = shadow_layer.filter(ImageFilter.GaussianBlur(12))
img = Image.alpha_composite(img, shadow_layer)
draw = ImageDraw.Draw(img)

# Tray.
draw.rounded_rectangle((132, 386, 380, 424), radius=19, fill=white)
# Arrow shaft.
draw.rounded_rectangle((234, 92, 278, 284), radius=22, fill=white)
# Arrow head.
draw.polygon([(158, 246), (354, 246), (256, 370)], fill=white)

img.save("icon-512.png")

for size in (16, 32, 48, 128):
    resized = img.resize((size, size), Image.LANCZOS)
    resized.save(f"icon{size}.png")

print("icons generated")
