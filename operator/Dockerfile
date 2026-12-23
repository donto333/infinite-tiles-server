FROM python:3.12-slim
RUN pip install --no-cache-dir 'psycopg[binary]==3.3.2'
WORKDIR /app
COPY --chmod=644 app.py index.html ./
USER 65534:65534
CMD ["python", "-u", "app.py"]
