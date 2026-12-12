"""Offline TOTP with automatic refresh. Secrets stay only in process memory."""
import base64,getpass,hashlib,hmac,struct,time

def decode_secret(secret):
    secret=secret.strip().replace(' ','').upper()
    key=base64.b32decode(secret+'='*((8-len(secret)%8)%8),casefold=True)
    if len(key)<16: raise ValueError('Secret too short')
    return key

def code_at(key,seconds):
    digest=hmac.new(key,struct.pack('>Q',int(seconds)//30),hashlib.sha1).digest();offset=digest[-1]&15
    return f'{(struct.unpack(">I",digest[offset:offset+4])[0]&0x7fffffff)%1000000:06d}'

def live_codes(key,clock=time.time,sleep=time.sleep,emit=None):
    if emit is None:
        emit=lambda line:print('\r'+line+'   ',end='',flush=True)
    while True:
        seconds=int(clock())
        emit(f'Code: {code_at(key,seconds)}   Valid for {30-seconds%30:02d}s')
        sleep(1)

def main(read_secret=getpass.getpass,clock=time.time,emit=print,live=False,sleep=time.sleep):
    emit('VoteLedger offline authenticator. Enter a setup secret for each user.')
    emit('Codes refresh automatically. Ctrl+C switches account; Q quits.' if live else 'Enter = same user; different secret = another user; Q = quit.')
    key=None
    try:
        while True:
            secret=read_secret('Setup secret (hidden; Enter = same user; Q = quit): ').strip()
            if secret.lower()=='q': break
            if secret:
                key=None
                try: key=decode_secret(secret)
                except (ValueError,base64.binascii.Error):
                    emit('Invalid Base32 setup secret. Please enter it again.');continue
            if key is None:
                emit('Enter a setup secret first.');continue
            if live:
                try: live_codes(key,clock,sleep)
                except KeyboardInterrupt: emit('\nRefresh stopped. Enter another secret, Enter to resume, or Q to quit.')
            else:
                seconds=int(clock());emit(f'Code: {code_at(key,seconds)}   Valid for {30-seconds%30}s')
    except (KeyboardInterrupt,EOFError): pass
    emit('Closed. This authenticator saved no setup secrets.')
if __name__=='__main__': main(live=True)
