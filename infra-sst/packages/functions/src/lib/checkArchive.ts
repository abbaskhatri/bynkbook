// Small, self-contained, text-only Letter document. All user strings are encoded
// as hex text, never interpolated into PDF commands. No external resources.
export type IssuedCopy = {
  business: string; account: string; number: string; date: string;
  confirmed: string; payee: string; address?: string | null; memo?: string | null;
  cents: bigint; entry: string; reconstructed?: boolean;
  bills: Array<{ bill_id: string; invoice_date: string; bill_amount_cents: string; applied_amount_cents: string }>;
};

const ink = "0.075 0.16 0.23";
const teal = "0.025 0.36 0.37";
const muted = "0.29 0.38 0.43";
const white = "1 1 1";
const money = (n: bigint) => "$" + (n / 100n).toLocaleString("en-US") + "." + String(n % 100n).padStart(2,"0");
const clean = (value: string) => value.normalize("NFC").replace(/\s+/gu, " ").trim();
const win = "\u20ac \u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152 \u017d  \u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153 \u017e\u0178";
function printable(s: string) {
  return Array.from(clean(s), ch => {
    const cp = ch.codePointAt(0)!;
    if (cp < 127 || (cp >= 160 && cp <= 255)) return ch;
    const i = win.indexOf(ch);
    // Keep unsupported characters distinguishable, never silently replace names.
    return i >= 0 ? String.fromCharCode(128 + i) : "[U+" + cp.toString(16).toUpperCase() + "]";
  }).join("");
}
function lines(s: string, n: number) {
  const result: string[] = [];
  let rest = printable(s);
  while (rest.length > n) {
    const gap = rest.lastIndexOf(" ", n);
    const end = gap > n / 2 ? gap : n;
    result.push(rest.slice(0,end));
    rest = rest.slice(end).trimStart();
  }
  return [...result,rest];
}

export function renderCheckArchive(c: IssuedCopy): Buffer {
  const pages: string[][] = [[]];
  let ops = pages[0];
  const box = (x:number,y:number,w:number,h:number,color:string) =>
    ops.push(color+" rg "+[x,792-y-h,w,h].join(" ")+" re f");
  const text = (x:number,y:number,s:string,size=10,bold=false,color=ink,width=540,encoded=false) => {
    const value = encoded ? s : printable(s);
    const hex = Buffer.from(value,"latin1").toString("hex");
    // Conservative Helvetica advance widths for long fields.
    let units = 0;
    for (const ch of value) units += /[il.,' :]/.test(ch) ? 0.34 : /[0-9]/.test(ch) ? 0.56
      : /[a-hj-kn-vxyz]/.test(ch) ? 0.63 : /[A-VXYZ]/.test(ch) ? 0.85 : 1.05;
    const scale = Math.min(100,Math.floor(100*width/Math.max(size*units,1)));
    ops.push(color+" rg BT /"+(bold?"B":"R")+" "+size+" Tf "+scale+" Tz "+x+" "+(792-y)+" Td <"+hex+"> Tj ET");
  };
  const label = (x:number,y:number,s:string) => text(x,y,s,8,true,muted);
  const rule = (y:number) => box(36,y,540,0.6,"0.73 0.81 0.83");
  const number = "#"+c.number;
  const heading = c.reconstructed ? "RECONSTRUCTED  /  NOT AN ORIGINAL" : "ISSUED CHECK  /  RECORD COPY";
  const banner = () => {
    box(0,0,612,32,ink);
    text(36,21,heading,10,true,white);
    text(426,21,"NON-NEGOTIABLE",10,true,white);
  };
  const more: string[] = [];
  const field = (title:string,s:string,n:number) => {
    const all = lines(s,n);
    if (all.length === 1) return all[0];
    more.push(title,...lines(s,70),"");
    return all[0]+" ... (see detail)";
  };
  box(0,32,612,220,"0.94 0.97 0.97");
  for (let i=0;i<11;i++) {
    const r=16+i*5;
    ops.push("0.81 0.90 0.90 RG 0.6 w 502 "+(634+r)+" m "+(502+r)+" 634 l 502 "+(634-r)+" l "+(502-r)+" 634 l h S");
  }
  banner();
  text(36,59,field("Issuer",c.business,40),16,true,ink,360,true);
  text(36,74,field("Account",c.account,49),9,false,muted,330,true);
  text(426,57,number,14,true,ink,150);
  text(426,76,c.date,11,true);
  label(36,105,"PAY TO THE ORDER OF");
  text(36,126,field("Payee",c.payee,42),14,true,ink,360,true);
  box(414,95,162,38,teal);
  text(426,120,money(c.cents),17,true,white,141);
  rule(141);
  const address = lines(c.address || "",60);
  if (address.length > 2) more.push("Mailing address",...lines(c.address || "",70),"");
  address.slice(0,2).forEach((s,i)=>text(36,159+i*13,s,10,false,ink,354,true));
  text(426,172,"COPY ONLY",15,true,teal);
  label(36,201,"MEMO");
  text(36,218,field("Memo",c.memo || "-",68),10,false,ink,525,true);
  text(36,240,"Confirmation (UTC)   "+c.confirmed,8,false,muted);
  text(400,240,"NOT VALID FOR PAYMENT",9,true,teal);
  const bill = (y:number,i:number) => {
    const row=c.bills[i];
    text(36,y,row.invoice_date || "-",9,false,ink,78);
    text(120,y,row.bill_id,8,false,ink,237);
    text(365,y,money(BigInt(row.bill_amount_cents)),9,false,ink,98);
    text(470,y,money(BigInt(row.applied_amount_cents)),9,true,teal,104);
  };
  const columns = (y:number) => {
    label(36,y,"INVOICE DATE"); label(120,y,"BILL REFERENCE");
    label(365,y,"BILL AMOUNT"); label(470,y,"APPLIED");
    rule(y+7);
  };
  for (const y of [252,504]) {
    ops.push("0.55 0.66 0.68 RG [3 3] 0 d 18 "+(792-y)+" m 594 "+(792-y)+" l S [] 0 d");
    text(36,y+30,y===252?"Payee voucher":"Business voucher",14,true);
    text(365,y+29,c.date,10,true);
    text(470,y+29,number,10,true,teal,105);
    text(36,y+50,lines(c.payee,54)[0],11,false,ink,375,true);
    text(470,y+50,money(c.cents),11,true,ink,105);
    columns(y+77);
    if (!c.bills.length) text(36,y+105,"No bill allocations",10,false,muted);
    for (let i=0;i<Math.min(5,c.bills.length);i++) bill(y+103+17*i,i);
    if(c.bills.length>5) text(36,y+191,"Additional allocations on following pages",9,true,teal);
    rule(y+201);
    label(36,y+220,"LEDGER ENTRY");
    text(120,y+220,c.entry || "Unavailable",9,false,muted,285);
    text(470,y+220,"RECORD COPY",8,true,teal);
  }
  text(36,772,"BynkBook   /   SSLT104  -  Issuance history only. Verify current status in Checks.",9,false,muted);
  const continuation = () => {
    ops=[];pages.push(ops);banner();
    text(36,63,"Payment detail",14,true);
    text(330,63,number+"    /    "+c.date,11,true,teal,244);
    text(36,770,"BynkBook   /   Record copy   /   Page "+pages.length,9,false,muted);
  };
  for(let i=5;i<c.bills.length;i++) {
    if((i-5)%32===0){continuation();columns(96);}
    bill(123+19*((i-5)%32),i);
  }
  more.forEach((line,i)=>{
    if(i%42===0)continuation();
    text(36,98+(i%42)*15,line,10,false,ink,540,true);
  });
  return pdf(pages);
}

function pdf(pages:string[][]) {
  const font = (name:string) => "<< /Type /Font /Subtype /Type1 /BaseFont /"+name+" /Encoding /WinAnsiEncoding >>";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count "+pages.length+" /Kids ["+pages.map((_,i)=>(5+i*2)+" 0 R").join(" ")+"] >>",
    font("Helvetica"),font("Helvetica-Bold"),
  ];
  for (const ops of pages) {
    const stream=ops.join("\n")+"\n";
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /R 3 0 R /B 4 0 R >> >> /Contents "+(objects.length+2)+" 0 R >>",
      "<< /Length "+stream.length+" >>\nstream\n"+stream+"endstream");
  }
  // All commands are ASCII, so string lengths equal byte offsets.
  let doc="%PDF-1.4\n";
  const offsets = objects.map((obj,i)=>{
    const pos=doc.length;
    doc+=(i+1)+" 0 obj\n"+obj+"\nendobj\n";
    return String(pos).padStart(10,"0")+" 00000 n \n";
  });
  const count=objects.length+1;
  return Buffer.from(doc+"xref\n0 "+count+"\n0000000000 65535 f \n"+offsets.join("")+
    "trailer\n<< /Size "+count+" /Root 1 0 R >>\nstartxref\n"+doc.length+"\n%%EOF\n","ascii");
}
