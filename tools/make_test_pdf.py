"""Génère un petit livre-jeu de test avec des liens internes (reportlab)."""
import random, sys
from reportlab.lib.pagesizes import A5
from reportlab.lib.styles import ParagraphStyle
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, PageBreak
from reportlab.lib.units import mm

N = 120
random.seed(7)
out = sys.argv[1] if len(sys.argv) > 1 else "livre-test.pdf"
num = ParagraphStyle("num", fontName="Times-Bold", fontSize=15, alignment=1, spaceBefore=10, spaceAfter=4)
txt = ParagraphStyle("txt", fontName="Times-Roman", fontSize=11, leading=14.5, firstLineIndent=12)
ttl = ParagraphStyle("ttl", fontName="Times-Bold", fontSize=26, alignment=1, leading=32)
lieux = ["un couloir humide", "une salle aux colonnes brisées", "un pont de corde", "une crypte silencieuse",
         "une forge abandonnée", "un escalier en colimaçon", "une grotte où coule une rivière", "une bibliothèque poussiéreuse"]
story = [Spacer(1, 40*mm), Paragraph("Le Donjon d'Essai", ttl), Spacer(1, 8*mm),
         Paragraph("Livre de test pour DF Pdf — 120 paragraphes reliés par des liens internes.", txt),
         Spacer(1, 6*mm), Paragraph('Pour commencer l\'aventure, <a href="#p1" color="darkred"><u>rendez-vous au 1</u></a>.', txt), PageBreak()]
for i in range(1, N + 1):
    story.append(Paragraph(f'<a name="p{i}"/>{i}', num))
    t = f"Vous arrivez dans {random.choice(lieux)}. " + " ".join(
        random.choice(["Une odeur de soufre flotte dans l'air.", "Des bruits de pas résonnent au loin.",
                       "Une torche vacille sur le mur.", "Le sol est couvert d'ossements.",
                       "Une inscription à demi effacée orne la porte."]) for _ in range(random.randint(1, 3)))
    story.append(Paragraph(t, txt))
    if i == N:
        story.append(Paragraph("Vous avez trouvé la sortie. Votre aventure se termine ici !", txt))
        continue
    choix = random.sample(range(1, N + 1), k=random.randint(1, 3))
    for c in choix:
        story.append(Paragraph(f'Si vous voulez {random.choice(["aller à gauche", "aller à droite", "ouvrir la porte", "fouiller la pièce", "descendre", "rebrousser chemin"])}, '
                               f'<a href="#p{c}" color="darkred"><u>rendez-vous au {c}</u></a>.', txt))
SimpleDocTemplate(out, pagesize=A5, leftMargin=14*mm, rightMargin=14*mm, topMargin=14*mm, bottomMargin=14*mm,
                  title="Le Donjon d'Essai").build(story)
print(out)
