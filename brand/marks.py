# Logo marks, round two. Everything is drawn on a 64 x 64 grid.
# Each mark returns a list of (path data, role, fill-rule); role is "ink" or "signal".
import math

def fmt(v): return f"{v:.2f}".rstrip("0").rstrip(".")

def smooth(points):
    """A smooth curve through the points (Catmull-Rom turned into Bezier pieces), without the leading M."""
    out = []
    n = len(points)
    for i in range(n - 1):
        p0 = points[max(i - 1, 0)]; p1 = points[i]; p2 = points[i + 1]; p3 = points[min(i + 2, n - 1)]
        c1 = (p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6)
        c2 = (p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6)
        out.append(f"C{fmt(c1[0])} {fmt(c1[1])} {fmt(c2[0])} {fmt(c2[1])} {fmt(p2[0])} {fmt(p2[1])}")
    return "".join(out)

def lin(a, b, n): return [a + (b - a) * i / (n - 1) for i in range(n)]

class Sock:
    """A windsock in a light breeze: a tapering tube that sags a little towards its tail."""
    KAPPA = 0.5522847498   # how far a Bezier handle reaches to draw a quarter of an ellipse

    def __init__(self, p0, p1, p2, w0, w1, k):
        self.p0, self.p1, self.p2, self.w0, self.w1, self.k = p0, p1, p2, w0, w1, k
    def c(self, t):
        a, b, c = self.p0, self.p1, self.p2
        return ((1-t)**2*a[0] + 2*(1-t)*t*b[0] + t*t*c[0], (1-t)**2*a[1] + 2*(1-t)*t*b[1] + t*t*c[1])
    def tan(self, t):
        a, b, c = self.p0, self.p1, self.p2
        x = 2*(1-t)*(b[0]-a[0]) + 2*t*(c[0]-b[0]); y = 2*(1-t)*(b[1]-a[1]) + 2*t*(c[1]-b[1])
        d = math.hypot(x, y); return (x/d, y/d)
    def w(self, t): return self.w0 + (self.w1 - self.w0) * t
    def q(self, t, side, inset=0.0):
        """A point on the top (side -1) or bottom (side +1) edge of the tube, at right angles to its centre line."""
        cx, cy = self.c(t); tx, ty = self.tan(t); w = self.w(t) - inset
        return (cx - ty * side * w, cy + tx * side * w)
    def edge(self, ta, tb, side, inset=0.0, n=5):
        """One long edge from ta to tb, as Bezier pieces with exact directions at every joint."""
        h = 1e-4
        ts = lin(ta, tb, n); dt = (tb - ta) / (n - 1)
        pts = [self.q(t, side, inset) for t in ts]
        der = [((self.q(t + h, side, inset)[0] - self.q(t - h, side, inset)[0]) / (2 * h),
                (self.q(t + h, side, inset)[1] - self.q(t - h, side, inset)[1]) / (2 * h)) for t in ts]
        out = []
        for i in range(n - 1):
            c1 = (pts[i][0] + der[i][0] * dt / 3, pts[i][1] + der[i][1] * dt / 3)
            c2 = (pts[i + 1][0] - der[i + 1][0] * dt / 3, pts[i + 1][1] - der[i + 1][1] * dt / 3)
            out.append(f"C{fmt(c1[0])} {fmt(c1[1])} {fmt(c2[0])} {fmt(c2[1])} {fmt(pts[i + 1][0])} {fmt(pts[i + 1][1])}")
        return "".join(out)
    def hoop(self, t, a, b, toward, inset=0.0):
        """Half a hoop around the tube at t, from point a to point b, bulging towards the tail (+1) or the mast (-1)."""
        K = self.KAPPA
        cx, cy = (a[0] + b[0]) / 2, (a[1] + b[1]) / 2
        ux, uy = a[0] - cx, a[1] - cy
        tx, ty = self.tan(t); reach = toward * (self.k * self.w(t) - inset)
        vx, vy = tx * reach, ty * reach
        pts = [(cx + ux + K * vx, cy + uy + K * vy), (cx + vx + K * ux, cy + vy + K * uy), (cx + vx, cy + vy),
               (cx + vx - K * ux, cy + vy - K * uy), (cx - ux + K * vx, cy - uy + K * vy), b]
        return "".join("C" + " ".join(f"{fmt(x)} {fmt(y)}" for x, y in pts[i:i + 3]) for i in (0, 3))
    def band(self, ta, tb, left=1.0, inset=0.0):
        top_a, top_b = self.q(ta, -1, inset), self.q(tb, -1, inset)
        bot_a, bot_b = self.q(ta, 1, inset), self.q(tb, 1, inset)
        return (f"M{fmt(top_a[0])} {fmt(top_a[1])}" + self.edge(ta, tb, -1, inset) + self.hoop(tb, top_b, bot_b, 1.0, inset)
                + self.edge(tb, ta, 1, inset) + self.hoop(ta, bot_a, top_a, left, inset) + "Z")
    def mouth(self, inset):
        top, bottom = self.q(0, -1, inset), self.q(0, 1, inset)
        return f"M{fmt(top[0])} {fmt(top[1])}" + self.hoop(0, top, bottom, 1.0, inset) + self.hoop(0, bottom, top, -1.0, inset) + "Z"

def windsock(stripes="rails", mast=(11.6, 4.8, 4.6, 59.2), p0=(23.6, 21.2), p1=(45, 19), p2=(60.2, 26.4), w0=14.4, w1=5.2, k=0.30,
             cuts=(0, .225, .39, .615, .78, 1), rim=2.7, rail=1.35):
    """stripes: "full" paints the white stripes (for dark backgrounds); "rails" leaves them open between
    two thin orange edges, so the sock stays in one piece on any light background."""
    s = Sock(p0, p1, p2, w0, w1, k)
    x, y, w, bottom = mast
    r = w / 2
    shapes = [(f"M{fmt(x)} {fmt(bottom)}V{fmt(y + r)}a{fmt(r)} {fmt(r)} 0 0 1 {fmt(w)} 0V{fmt(bottom)}z", "ink", "nonzero")]
    if stripes == "full":
        # The white stripes: the middle of the sock drawn first in the light colour, so no seams show.
        shapes.append((s.band(cuts[1] - 0.02, cuts[4] + 0.02), "ink", "nonzero"))
        shapes.append((s.band(cuts[0], cuts[1], left=-1.0) + s.mouth(rim), "signal", "evenodd"))
        shapes.append((s.band(cuts[2], cuts[3]) + s.band(cuts[4], cuts[5]), "signal", "nonzero"))
    else:
        whole = s.band(cuts[0], cuts[5], left=-1.0) + s.mouth(rim)
        gaps = s.band(cuts[1], cuts[2], inset=rail) + s.band(cuts[3], cuts[4], inset=rail)
        shapes.append((whole + gaps, "signal", "evenodd"))
    return shapes

def horizon_a(cx=31.6, cy=32, R=20.4, stroke=8.0, gap=2.3, tilt=20):
    """A lower-case a whose bowl is an attitude indicator in a banked turn."""
    r = R - stroke
    ring = (f"M{fmt(cx - R)} {fmt(cy)}a{fmt(R)} {fmt(R)} 0 1 0 {fmt(2*R)} 0a{fmt(R)} {fmt(R)} 0 1 0 {fmt(-2*R)} 0z"
            f"M{fmt(cx - r)} {fmt(cy)}a{fmt(r)} {fmt(r)} 0 1 0 {fmt(2*r)} 0a{fmt(r)} {fmt(r)} 0 1 0 {fmt(-2*r)} 0z")
    stem = f"M{fmt(cx + R - stroke)} {fmt(cy - R)}h{fmt(stroke)}v{fmt(2*R)}h{fmt(-stroke)}z"
    g = r - gap; a = math.radians(tilt)
    x1, y1 = cx - g * math.cos(a), cy + g * math.sin(a); x2, y2 = cx + g * math.cos(a), cy - g * math.sin(a)
    ground = f"M{fmt(x1)} {fmt(y1)}A{fmt(g)} {fmt(g)} 0 0 0 {fmt(x2)} {fmt(y2)}z"
    return [(ring, "ink", "evenodd"), (stem, "ink", "nonzero"), (ground, "signal", "nonzero")]

def block_ab():
    """AB in the chamfered block lettering painted on aircraft, standing on a datum line."""
    A = ("M6 47V21l7-7h10l7 7v26h-7.4v-8.6h-9.2V47z" "M13.4 31.6h9.2v-7.4l-2.9-2.9h-3.4l-2.9 2.9z")
    B = ("M34 14h17.6l6.4 6.2v6.3l-3.6 4 3.6 4v6.3L51.6 47H34z" "M41.4 21.3v5.9h7.9l1.5-1.5v-2.9l-1.5-1.5z" "M41.4 33.8v5.9h7.9l1.5-1.5v-2.9l-1.5-1.5z")
    return [(A + B, "ink", "evenodd"), ("M6 51.6h52v4.6H6z", "signal", "nonzero")]

MARKS = {"windsock": windsock, "horizon_a": horizon_a, "block_ab": block_ab}

def svg(name, ink, signal, tile=None, size=None, radius=0, pad=0, **kw):
    box = f"{-pad} {-pad} {64 + 2*pad} {64 + 2*pad}"
    dim = f' width="{size}" height="{size}"' if size else ""
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{box}"{dim}>']
    if tile:
        out.append(f'<rect x="{-pad}" y="{-pad}" width="{64 + 2*pad}" height="{64 + 2*pad}" rx="{radius}" fill="{tile}"/>')
    for d, role, rule in MARKS[name](**kw):
        out.append(f'<path fill="{signal if role == "signal" else ink}" fill-rule="{rule}" d="{d}"/>')
    out.append("</svg>")
    return "".join(out)
