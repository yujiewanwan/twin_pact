"""Verify the packaged UI and classpath without launching the application."""
from zipfile import ZipFile
from repo_paths import ROOT, TARGET

resources = ROOT / 'src/main/resources'
web = {'static/' + name for name in ('index.html', 'app.js', 'insights.js', 'style.css', 'valley.png')}
prefix = 'BOOT-INF/classes/'
with ZipFile(TARGET / 'twin-pact-4.4.1.jar') as jar:
    names = [n[len(prefix):] for n in jar.namelist() if n.startswith(prefix) and not n.endswith('/')]
    if {n for n in names if n.startswith('static/')} != web:
        raise SystemExit('Unexpected static resource set')
    for name in web | {'application.properties', 'schema.sql'}:
        if names.count(name) != 1 or jar.read(prefix + name) != (resources / name).read_bytes():
            raise SystemExit('Resource mismatch: ' + name)
    if 'pact/TwinPact.class' not in names or any(
        n.endswith(('.py', '.md', '.sqlite', '.db', '.sh', '.test.js')) or
        n.startswith(('legacy/', 'tests/', 'docs/')) for n in names
    ):
        raise SystemExit('Incorrect application classpath')
print('PASS JAR: 5 static files and 2 configuration/schema resources match source')
