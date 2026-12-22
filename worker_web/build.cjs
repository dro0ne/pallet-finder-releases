// Regenerate the standalone worker script after editing page.tsx.
const fs=require('node:fs'),path=require('node:path');
const vendor=path.resolve(__dirname,process.argv[2]||'node_modules');
const light=path.resolve(__dirname,process.argv[3]||'node_modules');
const {buildSync}=require(path.join(vendor,'esbuild'));
const output=buildSync({entryPoints:[path.join(__dirname,'page.tsx')],bundle:true,
    target:['es2020'],jsx:'automatic',nodePaths:[light,vendor],alias:{"react":"preact/compat","react-dom":"preact/compat","react/jsx-runtime":"preact/jsx-runtime"},minify:true,write:false,
    define:{'process.env.NODE_ENV':'"production"'},legalComments:'inline',charset:'utf8'});
const notices=[fs.readFileSync(path.join(light,'preact','LICENSE'),'utf8'),fs.readFileSync(path.join(vendor,'lucide-react','LICENSE'),'utf8')];
const license='/*!\n'+[...new Set(notices)].join('\n')+'\n*/\n';
fs.writeFileSync(path.join(__dirname,'check.js'),license+output.outputFiles[0].text);
