# The backup cutter's image (worker/containers/cutBox.ts): the same tools the GitHub cut runner installs
# (.github/workflows/job-cut.yml), so a job runs the same here. Only jobs/ goes in (.dockerignore); no key,
# no client file: the job fetches its spec and files from the studio's Worker with its signed job env.
FROM --platform=linux/amd64 python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg tesseract-ocr tesseract-ocr-eng libgles2 libegl1 libgl1 ca-certificates \
 && apt-get clean
WORKDIR /app
COPY jobs/ jobs/
RUN pip install --no-cache-dir -r jobs/requirements.txt pillow pillow-heif \
 && pip install --no-cache-dir torch torchvision --index-url https://download.pytorch.org/whl/cpu \
 && pip install --no-cache-dir "transformers>=4.45,<5" accelerate
ENV PYTHONUNBUFFERED=1 VISION_LOCAL=1 TEXT_LOCAL=1
# The Durable Object names the script per job type (BACKUP_SCRIPTS); this default never runs a job by itself.
CMD ["python3", "-c", "print('cut box: started without a job')"]
